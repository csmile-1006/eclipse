"use client";

import { Languages, Loader2, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { canvasScale } from "./browserCompat";
import type { Highlight } from "@/lib/reader/types";
import { findInNorm, parseAligned, type AlignedSeg } from "./alignment";
import { InlineMarkdown } from "./Markdown";
import { bodyFontSize, itemFontSize, readingOrder, type RawItem } from "./pdfText";

/** A text item of the page in page fractions. */
export interface Item {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotated text (e.g. the arXiv stamp running up the margin): never part of a translated block. */
  rot?: boolean;
}

export interface PageText {
  items: Item[];
  strs: string[]; // item text
  norm: string; // normalized page text (same rules as the text-layer index)
  map: number[]; // norm index → item index
}

/** A translated paragraph: where the source text was, and what replaces it. */
export interface Block {
  key: string;
  items: number[];
  box: Item;
  text: string;
  parts: { i: number; t: string }[]; // translated sentences (index into the aligned segments)
  heading: boolean;
  fontH: number; // median source line height (fraction of page height)
  rects: Highlight["rects"]; // source lines (to show on the original page)
}

const textCache = new WeakMap<
  PDFDocumentProxy,
  Map<number, Promise<PageText>>
>();

/** Page text with item boxes, from pdf.js (no DOM needed). */
export function pageText(pdf: PDFDocumentProxy, n: number): Promise<PageText> {
  let byPage = textCache.get(pdf);
  if (!byPage) textCache.set(pdf, (byPage = new Map()));
  const hit = byPage.get(n);
  if (hit) return hit;
  const p = (async () => {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: Item[] = [];
    const strs: string[] = [];
    let norm = "";
    const map: number[] = [];
    const push = (c: string, i: number) => {
      const ch = /\s/.test(c) ? " " : c.toLowerCase();
      if (ch === " " && (norm.length === 0 || norm.endsWith(" "))) return;
      norm += ch;
      map.push(i);
    };
    const all = tc.items.filter(
      (it): it is Extract<(typeof tc.items)[number], { str: string }> =>
        "str" in it,
    );
    // In the order the stored page text has (the translated sentences are found in it); figure and table text
    // (sometimes clipped away and invisible) isn't translated, so it isn't placed either.
    const raw = readingOrder(all as RawItem[], await bodyFontSize(pdf)).prose.map((i) => all[i]);
    raw.forEach((it, k) => {
      const [a, b, c, d, e, f] = it.transform as number[];
      const fontH = itemFontSize([a, b, c, d]);
      const rot = Math.abs(b) > Math.abs(a) * 0.2 || Math.abs(c) > Math.abs(d) * 0.2;
      const [x0, yBase] = vp.convertToViewportPoint(e, f) as number[];
      const width = it.width || it.str.length * fontH * 0.5;
      const idx = items.length;
      strs.push(it.str);
      items.push({
        x: x0 / vp.width,
        y: (yBase - fontH * 0.92) / vp.height,
        w: width / vp.width,
        h: (fontH * 1.16) / vp.height,
        ...(rot ? { rot } : {}),
      });
      const next = raw[k + 1]?.str ?? "";
      const dehyphen =
        /[a-z]-$/.test(it.str) && /^[a-z]/.test(next) && it.hasEOL;
      const t = dehyphen ? it.str.slice(0, -1) : it.str;
      for (const c of t) push(c, idx);
      if (!dehyphen && (it.hasEOL || !/\s$/.test(it.str))) push(" ", idx);
    });
    return { items, strs, norm, map };
  })();
  p.catch(() => byPage!.delete(n));
  byPage.set(n, p);
  return p;
}

/** Column of a text item by where it starts (right-column text starts past the middle); full width if it crosses it. */
const column = (b: Item) => (b.x >= 0.49 ? "R" : b.x + b.w <= 0.53 ? "L" : "F");

/**
 * A sentence's lines in reading order; a loosely matched sentence can swallow text far away
 * (e.g. a footnote), so keep only the longest run of lines without a big vertical jump — and the other runs
 * made of the sentence's own words (a sentence running on below a figure).
 */
function mainRun(ids: number[], items: Item[], own: (i: number) => boolean): number[] {
  if (ids.length < 2) return ids;
  const runs: number[][] = [[ids[0]]];
  for (let k = 1; k < ids.length; k++) {
    const prev = items[ids[k - 1]];
    const cur = items[ids[k]];
    const jump =
      Math.abs(cur.y - prev.y) > Math.max(prev.h, cur.h) * 3.2 &&
      Math.abs(cur.x - prev.x) < 0.3;
    if (jump) runs.push([ids[k]]);
    else runs[runs.length - 1].push(ids[k]);
  }
  const main = runs.reduce((a, b) => (b.length > a.length ? b : a));
  return runs.flatMap((r) => (r === main || r.every(own) ? r : []));
}

/** Groups aligned sentences into paragraph blocks positioned over their source lines. */
export function buildBlocks(text: PageText, segs: AlignedSeg[]): Block[] {
  let cursor = 0;
  const located = segs.map((seg) => {
    const r = findInNorm(text.norm, seg.s, cursor);
    if (!r) return [] as number[];
    cursor = r[0];
    const set = new Set<number>();
    for (let i = r[0]; i < r[1]; i++) set.add(text.map[i]);
    // Only lines whose words belong to the sentence: a loose match can span text in between
    // (a footnote between two columns of the same sentence).
    const words = new Set(seg.s.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []);
    const flat = seg.s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const all = [...set];
    const ids = all.filter((i, n) => {
      if (!text.items[i] || text.items[i].rot || text.items[i].h >= 0.06) return false;
      // The first and last lines may be shared with the neighbouring sentences — always keep them.
      if (n === 0 || n === all.length - 1) return true;
      const w = text.strs[i].toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
      const broken = /-\s*$/.test(text.strs[i]); // "im-" of "im-proved" at a line end
      return (
        w.length === 0 ||
        // Pieces of words count too: small caps and font changes split "RELATED" into "R" + "ELATED".
        w.filter((x) => words.has(x) || ((x.length >= 3 || broken) && flat.includes(x))).length / w.length >= 0.5
      );
    });
    const own = (i: number) => {
      const w = text.strs[i].toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
      return w.length >= 3 && w.every((x) => words.has(x));
    };
    return mainRun(ids, text.items, own);
  });
  const all = located.flat().map((i) => text.items[i]);
  const twoCol =
    all.length > 0 && all.filter((b) => b.w < 0.47).length / all.length > 0.6;
  const groups = new Map<
    string,
    {
      items: Set<number>;
      parts: { i: number; t: string }[];
      heading: boolean;
      order: number;
    }
  >();
  // A paragraph that is mostly full-width (title, figure caption, abstract on a one-column top) is one block,
  // even if a short label like "Figure 1:" sits in one half.
  const paraCols = new Map<number, { L: number; R: number; F: number }>();
  segs.forEach((seg, i) => {
    const c = paraCols.get(seg.p) ?? { L: 0, R: 0, F: 0 };
    located[i].forEach(
      (k) => (c[column(text.items[k])] += Math.max(text.items[k].w, 0.01)),
    );
    paraCols.set(seg.p, c);
  });
  const fullWidth = (p: number) => {
    const c = paraCols.get(p)!;
    return c.F > 0 && c.F >= c.L + c.R;
  };
  segs.forEach((seg, i) => {
    const ids = located[i];
    if (!ids.length) return;
    const boxes = ids.map((k) => text.items[k]);
    // Majority column of the sentence; full-width lines (title, captions, abstract) stay "F".
    const counts = { L: 0, R: 0, F: 0 };
    // Weighted by width, so a short label ("3.1") doesn't outvote the heading text next to it.
    boxes.forEach((b) => (counts[column(b)] += Math.max(b.w, 0.01)));
    const col =
      !twoCol || fullWidth(seg.p)
        ? "F"
        : counts.F >= counts.L && counts.F >= counts.R
          ? "F"
          : counts.R > counts.L
            ? "R"
            : "L";
    const key = `${seg.p}-${seg.h ? "h" : "b"}-${col}`;
    const g = groups.get(key) ?? {
      items: new Set<number>(),
      parts: [],
      heading: !!seg.h,
      order: i,
    };
    ids.forEach((k) => {
      const c = column(text.items[k]);
      if (col === "F" || c === col || c === "F") g.items.add(k);
      else {
        // The few words of a sentence that ran on into the other column: its translation is in
        // this block, so those words are only erased (an empty block over them).
        const restKey = `${seg.p}-rest-${c}`;
        const rest = groups.get(restKey) ?? {
          items: new Set<number>(),
          parts: [],
          heading: false,
          order: i + 0.5,
        };
        rest.items.add(k);
        groups.set(restKey, rest);
      }
    });
    g.parts.push({ i, t: seg.t });
    groups.set(key, g);
  });
  // A paragraph with a figure placed in the middle of it (the text runs on below the figure) is one block per
  // stretch of lines, so the translation doesn't cover the figure; each sentence goes where most of it is.
  const pieces: { key: string; items: number[]; parts: { i: number; t: string }[]; heading: boolean }[] = [];
  for (const [key, g] of [...groups.entries()].sort(
    (a, b) => a[1].order - b[1].order,
  )) {
    const items = [...g.items].sort((a, b) => text.items[a].y - text.items[b].y);
    if (!items.length) continue;
    const hs = items.map((k) => text.items[k].h).sort((a, b) => a - b);
    const lineH = hs[Math.floor(hs.length / 2)];
    const runs: number[][] = [[items[0]]];
    for (let n = 1; n < items.length; n++) {
      const prev = runs[runs.length - 1];
      const bottom = Math.max(...prev.map((k) => text.items[k].y + text.items[k].h));
      if (text.items[items[n]].y - bottom > lineH * 2) runs.push([items[n]]);
      else prev.push(items[n]);
    }
    if (runs.length === 1) {
      pieces.push({ key, items, parts: g.parts, heading: g.heading });
      continue;
    }
    const sets = runs.map((r) => new Set(r));
    const parts = runs.map(() => [] as { i: number; t: string }[]);
    for (const part of g.parts) {
      const counts = sets.map((set) => located[part.i].filter((k) => set.has(k)).length);
      parts[counts.indexOf(Math.max(...counts))].push(part);
    }
    runs.forEach((r, n) => pieces.push({ key: `${key}-${n}`, items: r, parts: parts[n], heading: g.heading }));
  }
  const raw: Block[] = [];
  for (const g of pieces) {
    const { key, items } = g;
    const bs = items.map((k) => text.items[k]);
    const x0 = Math.min(...bs.map((b) => b.x));
    const y0 = Math.min(...bs.map((b) => b.y));
    const x1 = Math.max(...bs.map((b) => b.x + b.w));
    const y1 = Math.max(...bs.map((b) => b.y + b.h));
    const hs = bs.map((b) => b.h).sort((a, b) => a - b);
    raw.push({
      key,
      items,
      box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
      text: g.parts.map((x) => x.t).join(" "),
      parts: g.parts,
      heading: g.heading,
      fontH: hs[Math.floor(hs.length / 2)] / 1.16,
      rects: bs,
    });
  }
  // The model sometimes numbers one caption or paragraph as two; blocks that overlap become one.
  const out: Block[] = [];
  const area = (b: Item) => b.w * b.h;
  const inter = (a: Item, b: Item) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  // Labels scattered inside a figure (axis names, legends) come out as one "sentence" spread over the
  // whole figure: typesetting it as a paragraph would cover the figure, so those stay as they are.
  const sparse = (b: Block) =>
    b.rects.length >= 3 && b.rects.reduce((n, r) => n + r.w * r.h, 0) / Math.max(1e-6, b.box.w * b.box.h) < 0.3;
  for (const blk of raw) {
    if (sparse(blk)) continue;
    const hit = out.find(
      (o) =>
        inter(o.box, blk.box) > 0.25 * Math.min(area(o.box), area(blk.box)),
    );
    if (!hit) {
      out.push(blk);
      continue;
    }
    const x0 = Math.min(hit.box.x, blk.box.x);
    const y0 = Math.min(hit.box.y, blk.box.y);
    const x1 = Math.max(hit.box.x + hit.box.w, blk.box.x + blk.box.w);
    const y1 = Math.max(hit.box.y + hit.box.h, blk.box.y + blk.box.h);
    hit.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    hit.items = [...new Set([...hit.items, ...blk.items])];
    hit.text = `${hit.text} ${blk.text}`;
    hit.parts = [...hit.parts, ...blk.parts];
    hit.heading = hit.heading && blk.heading;
    hit.rects = [...hit.rects, ...blk.rects];
    hit.fontH = Math.min(hit.fontH, blk.fontH);
  }
  return out;
}

/** Paints over the source text of translated blocks with the paper colour around each block. */
export function eraseSource(
  ctx: CanvasRenderingContext2D,
  blocks: Block[],
  text: PageText,
  W: number,
  H: number,
) {
  const sample = (x: number, y: number) => {
    const d = ctx.getImageData(
      Math.max(0, Math.min(W - 1, Math.round(x))),
      Math.max(0, Math.min(H - 1, Math.round(y))),
      1,
      1,
    ).data;
    return `rgb(${d[0]},${d[1]},${d[2]})`;
  };
  for (const b of blocks) {
    ctx.fillStyle = sample(b.box.x * W - 3, b.box.y * H - 3);
    for (const k of b.items) {
      const it = text.items[k];
      const pad = it.h * H * 0.08;
      ctx.fillRect(
        it.x * W - pad,
        it.y * H - pad,
        it.w * W + pad * 2,
        it.h * H + pad * 2,
      );
    }
  }
}

/** Blank paper right below each block (page fraction), measured on the original rendering. */
export function measureGrow(
  blocks: Block[],
  src: HTMLCanvasElement,
): Record<string, number> {
  // Blank paper right below a block can hold the (often longer) translation: measure it
  // on the original rendering, keeping a gap of about one line before the next content.
  const nextGrow: Record<string, number> = {};
  const W = src.width;
  const H = src.height;
  const isPaper = (d: Uint8ClampedArray, i: number, ref: number[]) =>
    Math.abs(d[i] - ref[0]) +
      Math.abs(d[i + 1] - ref[1]) +
      Math.abs(d[i + 2] - ref[2]) <
    14; // thin rules and light grey text count as content
  for (const b of blocks) {
    const x0 = Math.max(0, Math.floor(b.box.x * W));
    const wPx = Math.max(1, Math.min(W - x0, Math.ceil(b.box.w * W)));
    const y0 = Math.ceil((b.box.y + b.box.h) * H);
    const maxRows = Math.min(H - y0, Math.ceil(b.box.h * H * 0.6));
    if (maxRows <= 2) continue;
    const strip = src.getContext("2d")!.getImageData(x0, y0, wPx, maxRows).data;
    const ref = [strip[0], strip[1], strip[2]];
    let blank = 0;
    for (let r = 0; r < maxRows; r++) {
      let ok = true;
      for (let c = 0; c < wPx; c += 2) {
        if (!isPaper(strip, (r * wPx + c) * 4, ref)) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      blank++;
    }
    const gap = b.fontH * H * 1.1;
    if (blank > gap) nextGrow[b.key] = (blank - gap) / H;
  }
  return nextGrow;
}

/** Translated text fitted into its block: starts at the source font size and shrinks until it fits. */
function FittedText({
  block,
  grow,
  pageW,
  pageH,
  activeSeg,
  marks,
  onSeg,
}: {
  block: Block;
  grow: number; // extra height (page fraction) of blank space below the block
  pageW: number;
  pageH: number;
  activeSeg: number | null;
  marks?: Record<number, React.CSSProperties>;
  onSeg?: (idx: number | null, pin: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Korean sits a little larger than Latin at the same size; start just under the source size.
    let size = Math.max(
      5,
      Math.min(40, block.fontH * pageH * (block.heading ? 0.98 : 0.93)),
    );
    el.style.fontSize = `${size}px`;
    for (
      let i = 0;
      i < 50 && el.scrollHeight > el.clientHeight + 0.5 && size > 4.5;
      i++
    ) {
      size *= 0.95;
      el.style.fontSize = `${size}px`;
    }
  }, [block, grow, pageH, pageW]);
  return (
    <div
      ref={ref}
      data-translated-block
      onMouseLeave={() => onSeg?.(null, false)}
      className="absolute overflow-hidden text-[#1a1a1a]"
      style={{
        left: `${block.box.x * 100}%`,
        top: `${block.box.y * 100}%`,
        width: `${block.box.w * 100}%`,
        height: `${(block.box.h + grow) * 100 + 0.3}%`,
        lineHeight: block.heading ? 1.25 : 1.32,
        letterSpacing: "-0.02em",
        fontWeight: block.heading ? 700 : 400,
        fontFamily:
          "Pretendard Variable, Pretendard, -apple-system, 'Apple SD Gothic Neo', sans-serif",
        wordBreak: "keep-all",
        overflowWrap: "anywhere",
        textAlign: block.heading ? "left" : "justify",
      }}
    >
      {block.parts.map((part, k) => (
        <span key={part.i}>
          {k > 0 && " "}
          <span
            data-seg={part.i}
            onMouseEnter={() => onSeg?.(part.i, false)}
            onClick={() => {
              // Clicking pins the link, unless the reader is selecting text.
              if (!window.getSelection()?.toString()) onSeg?.(part.i, true);
            }}
            className={
              "cursor-pointer rounded-[2px] transition-colors " +
              (activeSeg === part.i ? "bg-sky-200/80" : "hover:bg-sky-100")
            }
            style={activeSeg === part.i ? undefined : marks?.[part.i]}
          >
            <InlineMarkdown>{part.t}</InlineMarkdown>
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * The page as it would look translated: the original rendering with the translated paragraphs'
 * source text erased and the translation typeset in its place. Figures, equations and anything
 * not translated stay as they are.
 */
export function TranslatedPage({
  pdf,
  pageNumber,
  width,
  height,
  scale,
  visible,
  translation,
  busy,
  error,
  onTranslate,
  activeSeg = null,
  marks,
  onSeg,
  className,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  width: number; // css px
  height: number;
  scale: number;
  visible: boolean;
  translation: string | undefined;
  busy: boolean;
  error: string | undefined;
  onTranslate: () => void;
  /** Sentence linked to the original page (from either side). */
  activeSeg?: number | null;
  /** Highlight styles mirrored from the source sentences. */
  marks?: Record<number, React.CSSProperties>;
  onSeg?: (idx: number | null, pin: boolean) => void;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState<number | null>(null);
  const [text, setText] = useState<PageText | null>(null);
  const [pristine, setPristine] = useState<HTMLCanvasElement | null>(null);

  const segs = useMemo(() => parseAligned(translation) ?? [], [translation]);
  const blocks = useMemo(
    () => (text && segs.length ? buildBlocks(text, segs) : []),
    [text, segs],
  );
  const grow = useMemo(
    () => (pristine ? measureGrow(blocks, pristine) : {}),
    [blocks, pristine],
  );

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void pageText(pdf, pageNumber).then((t) => alive && setText(t));
    return () => {
      alive = false;
    };
  }, [pdf, pageNumber, visible]);

  // Far from the screen (Safari): give the memory back, as PdfPage does.
  useEffect(() => {
    if (visible || rendered === null) return;
    const canvas = canvasRef.current;
    if (canvas) canvas.width = canvas.height = 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the canvas was just emptied
    setPristine(null);
    setRendered(null);
  }, [visible, rendered]);

  // Render the page once per scale into an offscreen canvas.
  useEffect(() => {
    if (!visible || rendered === scale) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    void (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      const dpr = canvasScale(vp.width, vp.height);
      const off = document.createElement("canvas");
      off.width = Math.floor(vp.width * dpr);
      off.height = Math.floor(vp.height * dpr);
      task = page.render({
        canvas: off,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      try {
        await task.promise;
      } catch {
        return;
      }
      if (cancelled) return;
      setPristine(off);
      setRendered(scale);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, scale, visible, rendered]);

  // Compose: original page, minus the source text of translated blocks (filled with the local paper colour).
  useEffect(() => {
    const src = pristine;
    const canvas = canvasRef.current;
    if (!src || !canvas || rendered === null) return;
    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(src, 0, 0);
    if (text) eraseSource(ctx, blocks, text, src.width, src.height);
  }, [blocks, pristine, rendered, text]);

  const done = blocks.length > 0;
  return (
    <div
      data-translated-page={pageNumber}
      className={
        className ??
        "relative shrink-0 overflow-hidden bg-white shadow-[0_1px_3px_rgba(0,0,0,0.12),0_4px_16px_-6px_rgba(0,0,0,0.12)]"
      }
      style={{ width, height }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      {rendered === null && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">
          {pageNumber}
        </div>
      )}
      {done && (
        <div className="absolute inset-0 select-text">
          {blocks.map((b) => (
            <FittedText
              key={b.key}
              block={b}
              grow={grow[b.key] ?? 0}
              pageW={width}
              pageH={height}
              activeSeg={activeSeg}
              marks={marks}
              onSeg={onSeg}
            />
          ))}
        </div>
      )}
      {(!translation || busy || error) && (
        <div className="absolute top-3 right-3 z-10 flex items-center gap-2 rounded-full border border-gray-200 bg-white/95 px-3 py-1.5 text-xs text-gray-600 shadow-sm">
          {busy ? (
            <>
              <Loader2 className="size-3.5 animate-spin" /> 번역 중…
            </>
          ) : error ? (
            <>
              <span className="max-w-56 truncate text-red-600" title={error}>
                번역하지 못했어요
              </span>
              <button
                type="button"
                onClick={onTranslate}
                className="flex items-center gap-1 font-medium text-violet-700"
              >
                <RotateCw className="size-3.5" /> 다시
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onTranslate}
              className="flex items-center gap-1 font-medium text-violet-700"
            >
              <Languages className="size-3.5" /> 이 페이지 번역
            </button>
          )}
        </div>
      )}
    </div>
  );
}
