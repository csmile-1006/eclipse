"use client";

import {
  BookMarked,
  ChevronDown,
  ChevronsUpDown,
  Copy,
  Highlighter,
  NotebookPen,
  Network,
  Eye,
  PenLine,
  History,
  Loader2,
  PanelBottom,
  PanelRight,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { ExplanationEntry, Highlight, PaperLookup, Reference, ReferenceList } from "@/lib/reader/types";
import { CitationCard, refKey } from "./CitationCard";
import { Markdown } from "./Markdown";
import { formatMathForCopy, useSettings } from "./settings";
import { HighlightsPanel } from "./HighlightsPanel";
import { AnswerMarkdown, Composer, DiscussionSection } from "./Discussion";
import { stripSources } from "./sources";
import type { ChatState, SummaryState } from "./usePanelState";
import { api, HttpError } from "./client-api";
import type { AutoPick } from "./useAutoHighlights";

export type PanelTab = "summary" | "notes" | "note" | "references" | "related" | "history";

export const PANEL_TABS: { id: PanelTab; label: string; icon: typeof Sparkles }[] = [
  { id: "summary", label: "요약·토론", icon: Sparkles },
  { id: "notes", label: "주석", icon: Highlighter },
  { id: "note", label: "노트", icon: NotebookPen },
  { id: "references", label: "참고문헌", icon: BookMarked },
  { id: "related", label: "관련 논문", icon: Network },
  { id: "history", label: "기록", icon: History },
];

interface Props {
  paperId: string;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  page: number;
  numPages: number;
  textReady: boolean;
  history: ExplanationEntry[];
  onDeleteHistory: (id: string) => void;
  onJump: (page: number) => void;
  chatSeed: string | null;
  onChatSeedUsed: () => void;
  summaryState: SummaryState;
  chatState: ChatState;
  highlights: Highlight[];
  onUpdateHighlight: (id: string, patch: Partial<Highlight>) => void;
  onDeleteHighlight: (id: string) => void;
  onJumpHighlight: (h: Highlight) => void;
  onLocateSource: (page: number, quote: string) => void;
  autoOn: boolean;
  autoPicks: Record<number, AutoPick[]>;
  autoBusy: Set<number>;
  onAutoToggle: () => void;
  onAutoAll: () => void;
  onAutoRegenerate: () => void;
  onJumpAuto: (page: number, pick: AutoPick) => void;
  onDeleteAuto: (page: number, s: string) => void;
  paperTitle: string;
  references: ReferenceList | null;
  refSummaries: Record<string, string>;
  onRefSummary: (key: string, text: string) => void;
  position: "right" | "bottom";
  onTogglePosition: () => void;
}

export function SidePanel(props: Props) {
  const { tab, onTab, position, onTogglePosition } = props;
  const bottom = position === "bottom";
  const { settings, update } = useSettings();
  const [size, setSize] = useState<number | null>(null); // live size while dragging
  const current = size ?? (bottom ? settings.panelHeight : settings.panelWidth);

  /** Drag the panel's inner edge to resize it (width on the right, height at the bottom). */
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const start = bottom ? e.clientY : e.clientX;
    const base = current;
    const max = bottom ? window.innerHeight * 0.8 : Math.min(1000, window.innerWidth * 0.7);
    const min = bottom ? 160 : 300;
    let last = base;
    const move = (ev: PointerEvent) => {
      const delta = start - (bottom ? ev.clientY : ev.clientX);
      last = Math.round(Math.max(min, Math.min(max, base + delta)));
      setSize(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      update(bottom ? { panelHeight: last } : { panelWidth: last });
      setSize(null);
    };
    document.body.style.cursor = bottom ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <aside
      className={cn(
        "relative flex shrink-0 flex-col bg-white",
        bottom ? "w-full border-t border-gray-200" : "h-full border-l border-gray-200",
      )}
      style={bottom ? { height: current } : { width: current, maxWidth: "100%" }}
    >
      <div
        role="separator"
        aria-orientation={bottom ? "horizontal" : "vertical"}
        aria-label="패널 크기 조절"
        title="끌어서 크기 조절 · 더블클릭하면 기본 크기"
        onPointerDown={startResize}
        onDoubleClick={() => update(bottom ? { panelHeight: 380 } : { panelWidth: 420 })}
        className={cn(
          "group absolute z-20 flex items-center justify-center",
          bottom ? "inset-x-0 -top-1.5 h-3 cursor-row-resize" : "inset-y-0 -left-1.5 w-3 cursor-col-resize",
        )}
      >
        <span
          className={cn(
            "rounded-full bg-gray-300 opacity-0 transition-opacity group-hover:opacity-100",
            size !== null && "bg-violet-500 opacity-100",
            bottom ? "h-1 w-10" : "h-10 w-1",
          )}
        />
      </div>
      <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-gray-100 px-2">
        {PANEL_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            title={t.label}
            onClick={() => onTab(t.id)}
            className={cn(
              "flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] transition-colors",
              tab === t.id ? "bg-violet-50 font-semibold text-violet-700" : "text-gray-500 hover:bg-gray-100",
            )}
          >
            <t.icon className="size-4" />
            <span className={cn(tab !== t.id && !bottom && "sr-only")}>{t.label}</span>
          </button>
        ))}
        <button
          type="button"
          title={bottom ? "사이드바를 오른쪽으로 보내기" : "사이드바를 아래로 보내기"}
          aria-label={bottom ? "사이드바를 오른쪽으로 보내기" : "사이드바를 아래로 보내기"}
          onClick={onTogglePosition}
          className="ml-auto rounded-lg p-1.5 text-gray-500 hover:bg-gray-100"
        >
          {bottom ? <PanelRight className="size-4" /> : <PanelBottom className="size-4" />}
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {tab === "summary" && <SummaryTab {...props} />}
        {tab === "notes" && <NotesTab {...props} />}
        {tab === "note" && <NoteTab {...props} />}
        {tab === "references" && <ReferencesTab {...props} />}
        {tab === "related" && <RelatedTab {...props} />}
        {tab === "history" && <HistoryTab {...props} />}
      </div>
    </aside>
  );
}

function NeedsText() {
  return (
    <p className="flex items-center gap-2 p-5 text-sm text-gray-500">
      <Loader2 className="size-4 animate-spin" /> 논문 텍스트를 추출하는 중입니다…
    </p>
  );
}

// ---------- summary tab: keyword dictionary · 3-line summary · detailed summary ----------

function SummaryTab(props: Props) {
  const { textReady, summaryState: st, chatState, page, paperId, onJump, onLocateSource, chatSeed, onChatSeedUsed } = props;
  const src = { paperId, onJump, onLocate: onLocateSource };
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const count = chatState.messages.length;
  const lastLen = chatState.messages[count - 1]?.content.length ?? 0;
  const prevCount = useRef(count);
  // Follow the conversation: jump to the discussion when a question is sent, keep the answer in view while it streams.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const grew = count > prevCount.current;
    if (grew || (chatState.busy && el.scrollHeight - el.scrollTop - el.clientHeight < 160))
      el.scrollTo({ top: el.scrollHeight, behavior: grew ? "smooth" : "auto" });
    prevCount.current = count;
  }, [count, lastLen, chatState.busy]);
  useEffect(() => {
    if (chatSeed) requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }));
  }, [chatSeed]);
  if (!textReady) return <NeedsText />;
  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {st.loaded && <SummarySections {...props} />}
        <DiscussionSection chat={chatState} page={page} src={src} />
      </div>
      <Composer chat={chatState} page={page} keywords={st.keywords} paperId={paperId} seed={chatSeed} onSeedUsed={onChatSeedUsed} />
    </div>
  );
}

function SummarySections({ summaryState: st, onJump, onLocateSource, paperId }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const src = { paperId, onJump, onLocate: onLocateSource };
  const { keywords, tldr, summary, busy, errors, run, stop } = st;
  const nothing = !keywords?.length && !tldr && !summary && !Object.values(busy).some(Boolean);
  if (nothing)
    return (
      <div className="flex flex-col items-start gap-3 px-5 py-8">
        <p className="text-sm leading-6 text-gray-600">
          논문 전체를 읽고 <b>키워드 사전</b>, <b>핵심 3줄</b>, <b>상세 요약</b>(문제·방법·결과·한계)을 만들어요. 결과는 로컬에 저장돼요.
        </p>
        {Object.values(errors).some(Boolean) && <p className="text-xs text-red-600">{Object.values(errors).find(Boolean)}</p>}
        <button
          type="button"
          onClick={() => (["keywords", "tldr", "summary"] as const).forEach((x) => void run(x))}
          className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700"
        >
          <Sparkles className="size-4" /> 요약 생성
        </button>
      </div>
    );

  const sel = keywords?.find((k) => k.term === selected) ?? null;
  return (
    <div className="space-y-1 px-3 pt-3">
      <Section
        title="키워드 사전"
        busy={busy.keywords}
        error={errors.keywords}
        copyText={keywords?.map((k) => `${k.term}: ${k.definition}`).join("\n")}
        onRegenerate={() => void run("keywords")}
        onStop={() => stop("keywords")}
        empty={!keywords?.length}
      >
        <div className="flex flex-wrap gap-1.5">
          {keywords?.map((k) => (
            <button
              key={k.term}
              type="button"
              onClick={() => setSelected((v) => (v === k.term ? null : k.term))}
              className={cn(
                "rounded-full px-3 py-1 text-[13px] transition-colors",
                selected === k.term ? "bg-violet-600 text-white" : "bg-gray-100 text-gray-800 hover:bg-gray-200",
              )}
            >
              {k.term}
            </button>
          ))}
        </div>
        {sel && (
          <div className="mt-2 rounded-lg border border-violet-100 bg-violet-50/60 px-3 py-2 text-[13px] leading-6">
            <span className="font-semibold">{sel.term}</span> — {sel.definition}
          </div>
        )}
      </Section>
      <Section
        title="핵심 3줄"
        busy={busy.tldr}
        error={errors.tldr}
        copyText={tldr ?? undefined}
        onRegenerate={() => void run("tldr")}
        onStop={() => stop("tldr")}
        empty={!tldr}
      >
        <Markdown className={cn("text-[14px]", busy.tldr && "reader-caret")}>{tldr ?? ""}</Markdown>
      </Section>
      <Section
        title="상세 요약"
        busy={busy.summary}
        error={errors.summary}
        copyText={summary ? stripSources(summary) : undefined}
        onRegenerate={() => void run("summary")}
        onStop={() => stop("summary")}
        empty={!summary}
      >
        <AnswerMarkdown text={summary ?? ""} busy={busy.summary} src={src} />
      </Section>
    </div>
  );
}

function Section({
  title,
  busy,
  error,
  copyText,
  onRegenerate,
  onStop,
  empty,
  children,
}: {
  title: string;
  busy: boolean;
  error?: string;
  copyText?: string;
  onRegenerate: () => void;
  onStop: () => void;
  empty: boolean;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const { settings } = useSettings();
  const [overflow, setOverflow] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const check = () => setOverflow(el.scrollHeight > 200);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapsed, empty]);

  return (
    <section className="rounded-xl px-2 py-2">
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => setCollapsed((v) => !v)} className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[15px] font-semibold">
          <ChevronDown className={cn("size-4 text-gray-400 transition-transform", collapsed && "-rotate-90")} />
          {title}
        </button>
        <div className="ml-auto flex items-center gap-0.5">
          {busy ? (
            <button type="button" onClick={onStop} title="중지" className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100">
              <Square className="size-3.5" />
            </button>
          ) : (
            <>
              {copyText && (
                <button
                  type="button"
                  title="복사"
                  onClick={() =>
                    void navigator.clipboard.writeText(formatMathForCopy(copyText, settings.mathCopy)).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1200);
                    })
                  }
                  className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                >
                  {copied ? <span className="text-[11px]">복사됨</span> : <Copy className="size-3.5" />}
                </button>
              )}
              <button type="button" title="다시 생성" onClick={onRegenerate} className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
                <RefreshCw className="size-3.5" />
              </button>
            </>
          )}
        </div>
      </div>
      {!collapsed && (
        <div className="relative mt-2 px-1">
          {empty ? (
            busy ? (
              <p className="flex items-center gap-2 text-sm text-gray-500">
                <Loader2 className="size-4 animate-spin" /> 생성 중…
              </p>
            ) : (
              <button type="button" onClick={onRegenerate} className="text-sm font-medium text-violet-700">
                생성하기
              </button>
            )
          ) : (
            <>
              <div ref={bodyRef} className={cn(!expanded && "max-h-[200px] overflow-hidden")}>
                {children}
              </div>
              {overflow && (
                <>
                  {!expanded && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-white to-transparent" />}
                  <button
                    type="button"
                    onClick={() => setExpanded((v) => !v)}
                    className="absolute right-2 bottom-1 flex items-center gap-1 rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 shadow-sm"
                    style={expanded ? { position: "static", marginTop: 8, marginLeft: "auto" } : undefined}
                  >
                    {expanded ? "접기" : "전체 보기"} <ChevronsUpDown className="size-3" />
                  </button>
                </>
              )}
            </>
          )}
          {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        </div>
      )}
    </section>
  );
}

// ---------- notes tab: highlights + memos ----------

function NotesTab(props: Props) {
  return (
    <HighlightsPanel
      title={props.paperTitle}
      highlights={props.highlights}
      autoPicks={props.autoPicks}
      autoBusy={props.autoBusy}
      autoOn={props.autoOn}
      numPages={props.numPages}
      onAutoToggle={props.onAutoToggle}
      onAutoAll={props.onAutoAll}
      onAutoRegenerate={props.onAutoRegenerate}
      onDeleteAuto={props.onDeleteAuto}
      onJumpAuto={props.onJumpAuto}
      onUpdateHighlight={props.onUpdateHighlight}
      onDeleteHighlight={props.onDeleteHighlight}
      onJumpHighlight={props.onJumpHighlight}
    />
  );
}

// ---------- note tab: a free-form Markdown note per paper ----------

function NoteTab({ paperId, highlights, page }: Props) {
  const [text, setText] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const version = useRef<string | null>(null);
  const changed = useRef(false); // typed here, not saved yet

  // Also on coming back: the note may have been written on another device meanwhile.
  useEffect(() => {
    const load = () => {
      if (changed.current) return;
      void api
        .getDocSince<{ text: string }>(paperId, "note", version.current)
        .then((r) => {
          if (!r || changed.current) return;
          version.current = r.version;
          setText(r.value?.text ?? "");
        })
        .catch(() => setText((t) => t ?? ""));
    };
    load();
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [paperId]);

  /** Saves over the version seen here; if another device wrote in between, both texts are kept. */
  const store = async (v: string): Promise<void> => {
    const body = (t: string) => ({ text: t, updatedAt: new Date().toISOString() });
    try {
      version.current = await api.putDoc(paperId, "note", body(v), version.current);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 409) throw e;
      const theirs = await api.getDocSince<{ text: string }>(paperId, "note", null);
      const other = theirs?.value?.text ?? "";
      const both = !other.trim() || v.includes(other) ? v : other.includes(v) ? other : `${other}\n\n--- 다른 기기에서 쓴 내용 ---\n\n${v}`;
      version.current = await api.putDoc(paperId, "note", body(both), theirs?.version);
      setText(both);
    }
  };

  const save = (v: string) => {
    setText(v);
    changed.current = true;
    setSaved("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void store(v)
        .then(() => {
          if (!timer.current) changed.current = false;
          setSaved("saved");
        })
        .catch(() => setSaved("idle"));
    }, 600);
  };

  const insert = (snippet: string) => {
    const el = area.current;
    const cur = text ?? "";
    const at = el ? el.selectionStart : cur.length;
    const next = cur.slice(0, at) + snippet + cur.slice(at);
    save(next);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = at + snippet.length;
      }
    });
  };

  if (text === null)
    return (
      <p className="flex items-center gap-2 p-5 text-sm text-gray-500">
        <Loader2 className="size-4 animate-spin" /> 불러오는 중…
      </p>
    );
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-gray-100 px-3 py-2 text-xs text-gray-500">
        <button
          type="button"
          onClick={() => setPreview((v) => !v)}
          className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-gray-100"
        >
          {preview ? <PenLine className="size-3.5" /> : <Eye className="size-3.5" />} {preview ? "편집" : "미리보기"}
        </button>
        <button type="button" onClick={() => insert(`\n(p.${page}) `)} className="rounded-md px-2 py-1 hover:bg-gray-100" disabled={preview}>
          현재 쪽 표시
        </button>
        <button
          type="button"
          disabled={preview || highlights.length === 0}
          onClick={() =>
            insert(
              "\n" +
                [...highlights]
                  .sort((a, b) => a.page - b.page)
                  .map((h) => `> ${h.text} (p.${h.page})${h.note ? `\n\n${h.note}` : ""}`)
                  .join("\n\n") +
                "\n",
            )
          }
          className="rounded-md px-2 py-1 hover:bg-gray-100 disabled:opacity-40"
        >
          주석 가져오기
        </button>
        <span className="ml-auto text-gray-400">{saved === "saving" ? "저장 중…" : saved === "saved" ? "저장됨" : ""}</span>
        <button
          type="button"
          title="복사"
          aria-label="노트 복사"
          onClick={() => void navigator.clipboard.writeText(text)}
          className="rounded p-1 hover:bg-gray-100"
        >
          <Copy className="size-3.5" />
        </button>
      </div>
      {preview ? (
        <div className="answer min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm leading-6">
          {text.trim() ? <Markdown>{text}</Markdown> : <p className="text-gray-400">아직 노트가 비어 있어요.</p>}
        </div>
      ) : (
        <textarea
          ref={area}
          value={text}
          onChange={(e) => save(e.target.value)}
          placeholder={"이 논문에 대한 생각을 자유롭게 적어 보세요. Markdown과 $수식$을 쓸 수 있어요.\n\n예) ## 핵심 아이디어\n- …"}
          className="min-h-0 flex-1 resize-none bg-transparent px-5 py-4 font-mono text-[13px] leading-6 outline-none"
          aria-label="논문 노트"
        />
      )}
    </div>
  );
}

// ---------- related papers tab ----------

interface Related {
  recommended: PaperLookup[];
  citing: PaperLookup[];
  source: "semanticscholar" | "arxiv" | null;
}

const asReference = (p: PaperLookup): Reference => ({
  label: "",
  text: p.title ?? "",
  title: p.title,
  year: p.year ? String(p.year) : null,
  firstAuthor: p.authors[0] ?? null,
  arxivId: p.arxivId,
  doi: null,
  url: p.url,
});

function RelatedTab({ paperId, refSummaries, onRefSummary, textReady }: Props) {
  const [data, setData] = useState<Related | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"recommended" | "citing">("recommended");
  const [loading, setLoading] = useState(false);

  const load = (refresh = false) => {
    setLoading(true);
    setError(null);
    fetch(`/api/papers/${paperId}/related${refresh ? "?refresh=1" : ""}`, { cache: "no-store" })
      .then(async (r) => {
        const body = (await r.json()) as Related & { error?: string };
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        setData(body);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };
  // Wait for the text (title, keywords) before the first search.
  const started = useRef(false);
  useEffect(() => {
    if (!textReady || started.current) return;
    started.current = true;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, [textReady]);

  const list = data ? data[view] : [];
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-gray-100 px-4 py-2 text-xs">
        {(["recommended", "citing"] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setView(k)}
            className={cn(
              "rounded-full border px-2.5 py-1",
              view === k ? "border-violet-300 bg-violet-50 font-semibold text-violet-700" : "border-gray-200 text-gray-600 hover:bg-gray-50",
            )}
          >
            {k === "recommended" ? "추천 논문" : "이 논문을 인용한 논문"} {data ? <span className="text-gray-400">{data[k].length}</span> : null}
          </button>
        ))}
        <button
          type="button"
          title="새로 찾기"
          aria-label="관련 논문 새로 찾기"
          disabled={loading}
          onClick={() => load(true)}
          className="ml-auto rounded p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-40"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#f7f7f9] px-3 py-3">
        {!textReady || (loading && !data) ? (
          <p className="flex items-center gap-2 p-2 text-sm text-gray-500">
            <Loader2 className="size-4 animate-spin" /> 관련 논문을 찾는 중…
          </p>
        ) : error && !data ? (
          <p className="p-2 text-sm text-red-600">{error}</p>
        ) : list.length === 0 ? (
          <p className="p-2 text-sm leading-6 text-gray-500">
            {view === "citing"
              ? data?.source === "arxiv"
                ? "인용 정보는 Semantic Scholar에서 가져와요. 지금은 연결이 원활하지 않아 추천 논문만 arXiv 검색으로 보여드려요. 잠시 후 새로 찾기를 눌러 보세요."
                : "아직 이 논문을 인용한 논문이 없어요."
              : "관련 논문을 찾지 못했어요."}
          </p>
        ) : (
          <>
            {data?.source === "arxiv" && (
              <p className="px-1 text-[11px] leading-4 text-gray-400">Semantic Scholar에 연결하지 못해 arXiv에서 키워드로 찾은 결과예요.</p>
            )}
            {list.map((p, i) => {
              const r = asReference(p);
              return (
                <CitationCard
                  key={`${view}-${p.arxivId ?? p.title}-${i}`}
                  paperId={paperId}
                  reference={r}
                  preset={p}
                  badge={p.year ? String(p.year) : "—"}
                  summary={refSummaries[refKey(r)]}
                  onSummary={onRefSummary}
                  defaultOpen={false}
                />
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

// ---------- references tab ----------

function ReferencesTab({ paperId, references, refSummaries, onRefSummary, textReady }: Props) {
  const [q, setQ] = useState("");
  if (!textReady || !references) return <NeedsText />;
  if (references.items.length === 0)
    return (
      <p className="p-5 text-sm leading-6 text-gray-500">
        이 논문에서 참고문헌 목록을 찾지 못했어요. (스캔본이거나 &quot;References&quot; 제목이 없는 형식일 수 있어요.)
      </p>
    );
  const needle = q.trim().toLowerCase();
  const list = references.items.filter((r) => !needle || r.text.toLowerCase().includes(needle) || r.label.toLowerCase() === needle);
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-gray-100 px-4 py-2">
        <div className="flex items-center gap-2 rounded-lg border border-gray-200 px-2.5 py-1.5">
          <Search className="size-3.5 text-gray-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`참고문헌 ${references.items.length}개 검색 (제목·저자·번호)`}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
          />
        </div>
        <p className="mt-1.5 text-[11px] text-gray-400">본문의 인용 번호를 클릭해도 이 정보가 바로 떠요.</p>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {list.map((r, i) => (
          <CitationCard
            key={`${r.label}-${i}`}
            paperId={paperId}
            reference={r}
            summary={refSummaries[refKey(r)]}
            onSummary={onRefSummary}
            defaultOpen={false}
          />
        ))}
      </div>
    </div>
  );
}

const KIND_LABEL = { explain: "설명", translate: "번역", figure: "그림·수식" } as const;

function HistoryTab({ history, onDeleteHistory, onJump }: Props) {
  if (history.length === 0)
    return (
      <p className="p-5 text-sm leading-6 text-gray-500">
        아직 기록이 없어요. 본문에서 문장을 드래그해 <b>설명</b>·<b>번역</b>을 누르거나, 상단의 <b>그림 설명</b>으로 그림·수식 영역을
        선택해 보세요.
      </p>
    );
  return (
    <div className="h-full space-y-3 overflow-y-auto px-4 py-4">
      {history.map((h) => (
        <div key={h.id} className="rounded-xl border border-gray-200 p-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-gray-500">
            <span className="rounded bg-violet-50 px-1.5 py-0.5 font-medium text-violet-700">{KIND_LABEL[h.kind]}</span>
            <button type="button" onClick={() => onJump(h.page)} className="hover:text-violet-700 hover:underline">
              p.{h.page}
            </button>
            <span>{new Date(h.createdAt).toLocaleString()}</span>
            <span className="uppercase">{h.provider}</span>
            <button type="button" aria-label="삭제" onClick={() => onDeleteHistory(h.id)} className="ml-auto rounded p-1 hover:bg-gray-100">
              <Trash2 className="size-3.5" />
            </button>
          </div>
          {h.quote && <p className="mb-2 line-clamp-3 border-l-2 border-violet-300 pl-2 text-xs leading-5 text-gray-500">{h.quote}</p>}
          <Markdown>{h.answer}</Markdown>
        </div>
      ))}
    </div>
  );
}
