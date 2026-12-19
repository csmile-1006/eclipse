"use client";

import { Languages, Loader2, Play, RefreshCw, Square, Type, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { api, streamAi } from "./client-api";
import { parseAligned, type AlignedSeg } from "./alignment";
import { InlineMarkdown, Markdown } from "./Markdown";
import { translationEngineFor, type ReaderSettings } from "./settings";
import { pageSentences, partsFor } from "@/lib/reader/sentences";

export interface Batch {
  running: boolean;
  done: number;
  total: number;
}

/** Page translations: stored per paper, streamed per page, with an "all pages" queue. */
export function usePageTranslations(paperId: string, settings: ReaderSettings) {
  const [saved, setSaved] = useState<Record<string, string>>({});
  const savedRef = useRef<Record<string, string>>({});
  const [live, setLive] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [batch, setBatch] = useState<Batch | null>(null);
  const aborts = useRef(new Map<number, AbortController>());
  const settingsRef = useRef(settings);
  const stopBatch = useRef(false);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Pages whose translation was dropped (their text changed) before the saved ones finished loading.
  const forgotten = useRef(new Set<number>());
  useEffect(() => {
    api.getData
      .translations(paperId)
      .then((t) => {
        const kept = Object.fromEntries(Object.entries(t).filter(([p]) => !forgotten.current.has(Number(p))));
        savedRef.current = kept;
        setSaved(kept);
      })
      .catch(() => undefined);
    const current = aborts.current;
    return () => current.forEach((a) => a.abort());
  }, [paperId]);

  // Each page is translated in up to 4 parts at once; "동시 번역" (Settings) caps how many AI calls
  // run at the same time across all pages.
  const texts = useRef<Promise<string[]> | null>(null);
  const running = useRef(0);
  const waiting = useRef<(() => void)[]>([]);
  const slot = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    const limit = Math.max(1, Math.min(8, Math.round(settingsRef.current.translateConcurrency || 8)));
    while (running.current >= limit) await new Promise<void>((r) => waiting.current.push(r));
    running.current++;
    try {
      return await fn();
    } finally {
      running.current--;
      waiting.current.shift()?.();
    }
  }, []);

  const translate = useCallback(
    async (page: number, force = false) => {
      // Already translating this page: keep that request (only an explicit retry restarts it).
      if (aborts.current.has(page) && !force) return false;
      aborts.current.get(page)?.abort();
      const ac = new AbortController();
      aborts.current.set(page, ac);
      setBusy((b) => new Set(b).add(page));
      setErrors((e) => ({ ...e, [page]: "" }));
      setLive((l) => ({ ...l, [page]: "" }));
      const s = settingsRef.current;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        texts.current ??= api.getData.text(paperId).catch(() => {
          texts.current = null;
          return [] as string[];
        });
        const pageText = (await texts.current)[page - 1] ?? "";
        const parts = partsFor(pageSentences(pageText).length);
        const outputs: string[] = Array(parts).fill("");
        // Streamed text is shown at most 5 times a second: several pages stream at once, and redrawing the
        // reader on every chunk kept it too busy to respond (menus and dialogs opened seconds late).
        const show = () => {
          timer ??= setTimeout(() => {
            timer = null;
            if (!ac.signal.aborted) setLive((l) => ({ ...l, [page]: outputs.join("") }));
          }, 200);
        };
        const results = await Promise.all(
          Array.from({ length: parts }, (_, part) =>
            slot(() => {
              if (ac.signal.aborted) return Promise.resolve("");
              return streamAi(
                { ...translationEngineFor(s), task: "translate-page", paperId, page, part, parts, lang: s.lang },
                (t) => {
                  outputs[part] = t;
                  show();
                },
                ac.signal,
              );
            }),
          ),
        );
        if (ac.signal.aborted) return false;
        const failed = results.find((r) => r.includes("[오류]"));
        if (failed) throw new Error(failed.replace(/[\s\S]*\[오류\]/, "").trim());
        // A page with nothing to translate (a full-page figure) is stored as a blank line, so it isn't retried.
        const full = results.map((r) => r.trim()).filter(Boolean).join("\n") || "\n";
        const next = { ...savedRef.current, [page]: full };
        savedRef.current = next;
        setSaved(next);
        await api.putData(paperId, "translations", next).catch(() => undefined);
        return true;
      } catch (e) {
        if (!ac.signal.aborted) setErrors((er) => ({ ...er, [page]: (e as Error).message }));
        return false;
      } finally {
        if (timer) clearTimeout(timer);
        // A newer request for this page may have replaced this one; leave its state alone.
        if (aborts.current.get(page) === ac) {
          aborts.current.delete(page);
          setBusy((b) => {
            const n = new Set(b);
            n.delete(page);
            return n;
          });
          setLive((l) => {
            const n = { ...l };
            delete n[page];
            return n;
          });
        }
      }
    },
    [paperId, slot],
  );

  /** Drops saved translations of these pages (made from text that has since been extracted differently). */
  const forget = useCallback(
    (pages: number[]) => {
      pages.forEach((p) => forgotten.current.add(p));
      const next = { ...savedRef.current };
      for (const p of pages) delete next[p];
      if (Object.keys(next).length === Object.keys(savedRef.current).length) return;
      savedRef.current = next;
      setSaved(next);
      void api.putData(paperId, "translations", next).catch(() => undefined);
    },
    [paperId],
  );

  /** Translates every page that has no translation yet, N at a time (Settings → 동시 번역), from `startAt` on. */
  const translateAll = useCallback(
    async (numPages: number, startAt = 1) => {
      const order = Array.from({ length: numPages }, (_, i) => ((startAt - 1 + i) % numPages) + 1);
      const todo = order.filter((p) => !savedRef.current[p]);
      stopBatch.current = false;
      setBatch({ running: true, done: numPages - todo.length, total: numPages });
      let next = 0;
      const worker = async () => {
        while (!stopBatch.current && next < todo.length) {
          const p = todo[next++];
          await translate(p);
          setBatch((b) => (b ? { ...b, done: b.done + 1 } : b));
        }
      };
      const n = Math.max(1, Math.min(8, Math.round(settingsRef.current.translateConcurrency || 8)));
      await Promise.all(Array.from({ length: Math.min(n, todo.length) }, worker));
      setBatch((b) => (b ? { ...b, running: false } : b));
    },
    [translate],
  );

  const stopAll = useCallback(() => {
    stopBatch.current = true;
    aborts.current.forEach((a) => a.abort());
    setBatch((b) => (b ? { ...b, running: false } : b));
  }, []);

  return { saved, live, busy, errors, batch, translate, translateAll, stopAll, forget };
}

const FONT_SIZES = [14, 16, 18];

/** Translation shown next to its page, the same height as the page. */
export function TranslationPane({
  autoTranslate,
  onAutoTranslate,
  activeSeg,
  marks,
  onSegHover,
  onSegClick,
  page,
  numPages,
  width,
  height,
  zoom = 1,
  text,
  busy,
  error,
  batch,
  fontSize,
  onTranslate,
  onTranslateAll,
  onStopAll,
  onFontSize,
  onClose,
}: {
  page: number;
  numPages: number;
  width: number;
  height: number;
  /** Page zoom relative to the default: the translation grows and shrinks with the page beside it. */
  zoom?: number;
  text: string | undefined;
  busy: boolean;
  error: string | undefined;
  batch: Batch | null;
  fontSize: number;
  onTranslate: () => void;
  onTranslateAll: () => void;
  onStopAll: () => void;
  onFontSize: (size: number) => void;
  onClose: () => void;
  autoTranslate: boolean;
  onAutoTranslate: (on: boolean) => void;
  activeSeg: number | null;
  /** Highlight styles mirrored from the source sentences. */
  marks?: Record<number, React.CSSProperties>;
  onSegHover: (idx: number | null) => void;
  onSegClick: (idx: number) => void;
}) {
  const segs = parseAligned(text);
  const z = Math.max(0.3, Math.min(3, zoom));
  return (
    <div
      className="flex shrink-0 flex-col overflow-hidden rounded-sm bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_8px_rgb(0_0_0/0.06)]"
      style={{ width, height }}
      data-translation-page={page}
    >
      {/* The controls shrink with a zoomed-out page (so they don't wrap), but don't grow past normal size. */}
      <div className="flex shrink-0 items-center gap-2 border-b border-gray-100 px-3 py-2 whitespace-nowrap" style={{ zoom: Math.min(1, z) }}>
        <AllPagesChip batch={batch} onStart={onTranslateAll} onStop={onStopAll} />
        <button
          type="button"
          role="switch"
          aria-checked={autoTranslate}
          title="스크롤해서 보이는 페이지를 자동으로 번역"
          onClick={() => onAutoTranslate(!autoTranslate)}
          className={cn(
            "rounded-md px-1.5 py-1 text-[11px] font-semibold",
            autoTranslate ? "bg-violet-600 text-white" : "text-gray-500 hover:bg-gray-50",
          )}
        >
          자동 {autoTranslate ? "ON" : "OFF"}
        </button>
        <span className="mx-auto text-sm font-semibold tabular-nums">
          {page} / {numPages}
        </span>
        <button
          type="button"
          title="다시 번역"
          disabled={busy}
          onClick={onTranslate}
          className="rounded-lg border border-gray-200 p-1.5 text-gray-500 hover:bg-gray-50 disabled:opacity-40"
        >
          <RefreshCw className="size-3.5" />
        </button>
        <button
          type="button"
          title="글자 크기"
          onClick={() => onFontSize(FONT_SIZES[(FONT_SIZES.indexOf(fontSize) + 1) % FONT_SIZES.length])}
          className="rounded-lg border border-gray-200 p-1.5 text-gray-500 hover:bg-gray-50"
        >
          <Type className="size-3.5" />
        </button>
        <button type="button" title="번역 닫기" onClick={onClose} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100">
          <X className="size-4" />
        </button>
      </div>
      <div
        className="relative min-h-0 flex-1 overflow-y-auto"
        style={{ fontSize: Math.max(7, fontSize * z), padding: `${16 * z}px ${20 * z}px` }}
        data-tr-scroll={page}
      >
        {segs && segs.length > 0 ? (
          <AlignedBody segs={segs} busy={busy} active={activeSeg} marks={marks} onHover={onSegHover} onClick={onSegClick} />
        ) : text && !segs ? (
          <Markdown className={cn("reader-translation", busy && "reader-caret")}>{text}</Markdown>
        ) : busy ? (
          <p className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="size-4 animate-spin" /> {page}페이지 번역 중…
          </p>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <Languages className="size-7 text-gray-300" />
            <p className="text-sm text-gray-500">이 페이지는 아직 번역하지 않았어요.</p>
            <button
              type="button"
              onClick={onTranslate}
              className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700"
            >
              {page}페이지 번역
            </button>
          </div>
        )}
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </div>
  );
}

function AllPagesChip({ batch, onStart, onStop }: { batch: Batch | null; onStart: () => void; onStop: () => void }) {
  if (batch?.running)
    return (
      <button
        type="button"
        onClick={onStop}
        title="모든 페이지 번역 중지"
        className="flex items-center gap-1.5 rounded-md bg-violet-50 px-2 py-1 text-[11px] font-semibold text-violet-700"
      >
        <Loader2 className="size-3 animate-spin" /> 모든 페이지 {batch.done}/{batch.total}
        <Square className="size-3" />
      </button>
    );
  return (
    <button
      type="button"
      onClick={onStart}
      title="번역 안 된 모든 페이지를 차례로 번역"
      className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-gray-500 hover:bg-gray-50"
    >
      모든 페이지
      <span className="flex items-center gap-0.5 rounded bg-gray-900 px-1.5 py-0.5 font-semibold text-white">
        <Play className="size-2.5 fill-white" /> 시작
      </span>
    </button>
  );
}

/** Small tab on a page's right edge (outside translation mode): translate this page / all pages. */
export function PageSideTab({ onTranslatePage, onTranslateAll, batch }: { onTranslatePage: () => void; onTranslateAll: () => void; batch: Batch | null }) {
  return (
    <div
      data-popup
      className="absolute top-3 left-full ml-2 flex w-[60px] flex-col items-center gap-1 rounded-xl border border-gray-200 bg-white py-2 text-center shadow-sm"
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <button type="button" onClick={onTranslatePage} className="flex flex-col items-center gap-0.5 rounded-lg px-1 py-1 hover:bg-gray-50" title="이 페이지 번역">
        <Languages className="size-4 text-gray-700" />
        <span className="text-[11px] leading-tight font-semibold text-gray-800">
          페이지
          <br />
          번역
        </span>
      </button>
      <div className="h-px w-8 bg-gray-200" />
      <button type="button" onClick={onTranslateAll} className="flex flex-col items-center gap-0.5 rounded-lg px-1 py-1 hover:bg-gray-50" title="모든 페이지 번역">
        <span className="text-[10px] leading-tight text-gray-500">
          모든
          <br />
          페이지
        </span>
        {batch?.running ? (
          <span className="text-[10px] font-semibold text-violet-700 tabular-nums">
            {batch.done}/{batch.total}
          </span>
        ) : (
          <span className="rounded bg-gray-900 px-1.5 py-0.5 text-[10px] font-semibold text-white">시작</span>
        )}
      </button>
    </div>
  );
}

/** Translation rendered sentence by sentence; each sentence is linked to its source sentence. */
function AlignedBody({
  segs,
  busy,
  active,
  marks,
  onHover,
  onClick,
}: {
  segs: AlignedSeg[];
  busy: boolean;
  active: number | null;
  marks?: Record<number, React.CSSProperties>;
  onHover: (idx: number | null) => void;
  onClick: (idx: number) => void;
}) {
  const blocks: { p: number; h: boolean; items: { seg: AlignedSeg; idx: number }[] }[] = [];
  segs.forEach((seg, idx) => {
    const last = blocks[blocks.length - 1];
    if (last && last.p === seg.p && !seg.h && !last.h) last.items.push({ seg, idx });
    else blocks.push({ p: seg.p, h: !!seg.h, items: [{ seg, idx }] });
  });
  const sentence = ({ seg, idx }: { seg: AlignedSeg; idx: number }) => (
    <span
      key={idx}
      data-seg={idx}
      onMouseEnter={() => onHover(idx)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onClick(idx)}
      className={cn("cursor-pointer rounded-[3px] transition-colors", active === idx ? "bg-sky-200/80" : "hover:bg-sky-100")}
      style={active === idx ? undefined : marks?.[idx]}
    >
      <InlineMarkdown>{seg.t}</InlineMarkdown>{" "}
    </span>
  );
  return (
    <div className={cn("reader-md reader-translation", busy && "reader-caret")}>
      {blocks.map((b, i) =>
        b.h ? (
          <h3 key={i}>{b.items.map(sentence)}</h3>
        ) : (
          <p key={i}>{b.items.map(sentence)}</p>
        ),
      )}
    </div>
  );
}
