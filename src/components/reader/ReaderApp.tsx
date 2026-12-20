"use client";

import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Languages,
  Library,
  Loader2,
  MessageSquare,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  ScanSearch,
  Sparkles,
  StickyNote,
  PanelLeft,
  Search as SearchIcon,
  Keyboard,
  PenLine,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import "pdfjs-dist/web/pdf_viewer.css";
import { cn } from "@/lib/utils";
import type {
  ExplanationEntry,
  Highlight,
  HighlightColor,
  PaperMeta,
  Reference,
  ReferenceList,
} from "@/lib/reader/types";
import { TEXT_VERSION } from "@/lib/reader/types";
import { proseOf } from "@/lib/reader/sentences";
import { bodyFontSize, pageTextOf, type RawItem } from "./pdfText";
import { matchReferences } from "@/lib/reader/references";
import { AnswerCard, type CardState } from "./AnswerCard";
import { CitationCard } from "./CitationCard";
import {
  HIGHLIGHT_COLORS,
  highlightAt,
  rectsFromRange,
  type PageRects,
} from "./highlights";
import { EclipseMark } from "./EclipseLogo";
import { api, streamAi } from "./client-api";
import { PdfPage, type PageSize, type Rect } from "./PdfPage";
import { ProviderControls } from "./ProviderControls";
import {
  engineFor,
  SettingsProvider,
  themeProps,
  translationEngineFor,
  useSettings,
} from "./settings";
import {
  PageSideTab,
  TranslationPane,
  usePageTranslations,
} from "./PageTranslation";
import {
  linkAt,
  loadLinks,
  locateMention,
  mentionIn,
  resolveDest,
  type LinkArea,
  type LinkTarget,
} from "./internalLinks";
import { LinkPreview } from "./LinkPreview";
import { TranslatedPage } from "./TranslatedPage";
import { PaperOrganize } from "./PaperOrganize";
import { EditableTitle } from "./EditableTitle";
import { SaveToLibraryDialog } from "./SaveToLibraryDialog";
import { AutoHighlightMenu } from "./AutoHighlightMenu";
import { ShareMenu } from "./ShareMenu";
import { segMarks } from "./segMarks";
import { titleFromFirstPage } from "./titleFromPage";
import {
  arxivIdOf,
  isFixedTitle,
  isPlaceholderTitle,
  sameTitle,
} from "@/lib/reader/paperTitle";
import type { TranslateLayout } from "./settings";
import {
  DrawingLayer,
  DrawPalette,
  PEN_COLORS,
  type DrawTool,
  type Stroke,
} from "./Drawing";
import {
  useAutoHighlights,
  type AutoPick,
  type AutoRects,
} from "./useAutoHighlights";
import {
  findSentence,
  indexOfPosition,
  locateSegments,
  pageIndex,
  parseAligned,
  rectsFor,
} from "./alignment";
import { PANEL_TABS, SidePanel, type PanelTab } from "./SidePanel";
import { useChat, useSummary } from "./usePanelState";
import { useZoomGestures } from "./useZoomGestures";
import { ShortcutHelp } from "./ShortcutHelp";
import { ReaderNav } from "./ReaderNav";
import { countMatches, SearchBar } from "./SearchBar";
import "./reader.css";

const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const PAGE_GAP = 16;
const DEFAULT_SCALE = 1.25;

export function ReaderApp({ id }: { id: string }) {
  return (
    <SettingsProvider>
      <Reader id={id} />
    </SettingsProvider>
  );
}

interface SelectionPopup {
  text: string;
  page: number;
  top: number;
  left: number;
  ranges: PageRects[];
}

interface CitePopover {
  refs: Reference[];
  context: string;
  top: number;
  left: number;
}

interface HighlightPopover {
  id: string;
  top: number;
  left: number;
  focusNote: boolean;
}

function Reader({ id }: { id: string }) {
  const { settings, update } = useSettings();
  const [paper, setPaper] = useState<PaperMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [scale, setScale] = useState(DEFAULT_SCALE);
  const [fitDone, setFitDone] = useState(false);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState<string | null>(null); // null = show current page
  const [visible, setVisible] = useState<Set<number>>(new Set([1, 2]));
  const [textReady, setTextReady] = useState(false);
  const [extracting, setExtracting] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [tab, setTab] = useState<PanelTab>("summary");
  const [capture, setCapture] = useState(false);
  const [popup, setPopup] = useState<SelectionPopup | null>(null);
  const [cards, setCards] = useState<CardState[]>([]);
  const [history, setHistory] = useState<ExplanationEntry[]>([]);
  const [chatSeed, setChatSeed] = useState<string | null>(null);
  const [translateMode, setTranslateMode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // Open by default on wide screens; the reader's choice is remembered.
  const [narrow] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1100,
  );
  const [leftNarrow, setLeftNarrow] = useState(false); // small screens: closed unless opened now
  const leftOpen = narrow ? leftNarrow : settings.leftPanel;
  const setLeftOpen = (v: boolean | ((cur: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(leftOpen) : v;
    if (narrow) setLeftNarrow(next);
    else update({ leftPanel: next });
  };
  const [saveOpen, setSaveOpen] = useState(false);
  const [search, setSearch] = useState<{
    open: boolean;
    query: string;
    counts: number[];
    cur: number;
  }>({ open: false, query: "", counts: [], cur: 0 });
  const [searchRects, setSearchRects] = useState<
    Map<number, { rects: Highlight["rects"]; active: boolean }[]>
  >(new Map());
  const pageTextsRef = useRef<string[] | null>(null);
  const [sync, setSync] = useState<{
    page: number;
    idx: number;
    rects: Highlight["rects"];
    pinned: boolean;
  } | null>(null);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [hlPopover, setHlPopover] = useState<HighlightPopover | null>(null);
  const [references, setReferences] = useState<ReferenceList | null>(null);
  const [refSummaries, setRefSummaries] = useState<Record<string, string>>({});
  const [citePopover, setCitePopover] = useState<CitePopover | null>(null);
  const highlightsRef = useRef<Highlight[]>([]);
  // Long-running work lives here (not in tabs) so it continues while switching tabs.
  const summaryState = useSummary(id, settings, textReady);
  const chatState = useChat(id, settings);
  const tr = usePageTranslations(id, settings);
  const forgetTranslations = useRef(tr.forget);
  useEffect(() => {
    forgetTranslations.current = tr.forget;
  }, [tr.forget]);
  const auto = useAutoHighlights(id, settings);
  const [linkPreview, setLinkPreview] = useState<{
    target: LinkTarget;
    top: number;
    left: number;
    pinned: boolean;
  } | null>(null);
  const linksRef = useRef(new Map<number, LinkArea[]>());
  const hoverRef = useRef<{
    link: LinkArea | null;
    timer: ReturnType<typeof setTimeout> | null;
    inPreview: boolean;
  }>({
    link: null,
    timer: null,
    inPreview: false,
  });
  // Translation views: "side" = sentence-linked text pane, "dual" = translated page next to the original, "only" = translated pages only.
  const layout: TranslateLayout =
    settings.translateLayout === "dual" || settings.translateLayout === "only"
      ? settings.translateLayout
      : "side";
  const sideBySide = translateMode && layout === "side";
  const dualMode = translateMode && layout === "dual";
  const onlyMode = translateMode && layout === "only";
  const overlayMode = dualMode || onlyMode;
  const [autoRects, setAutoRects] = useState<Map<number, AutoRects[]>>(
    new Map(),
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const aborts = useRef(new Map<string, AbortController>());
  const restoredRef = useRef(false);
  const restoredAt = useRef<{ page: number; at: number } | null>(null);

  // Load paper metadata, the PDF, page sizes; extract text once and save it locally.
  useEffect(() => {
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      try {
        const meta = await api.getPaper(id);
        if (cancelled) return;
        setPaper(meta);
        if (meta.noPdf) return setError("아직 PDF가 없는 논문이에요. 라이브러리에서 이 논문을 눌러 PDF를 추가해 주세요.");
        setPage(meta.lastPage || 1);
        void api.updatePaper(id, { lastOpenedAt: new Date().toISOString() });
        api.getData
          .explanations(id)
          .then((h) => !cancelled && setHistory(h))
          .catch(() => undefined);
        api
          .getDoc<Highlight[]>(id, "highlights")
          .then((h) => {
            if (cancelled || !h) return;
            highlightsRef.current = h;
            setHighlights(h);
          })
          .catch(() => undefined);
        api
          .getDoc<Record<string, string>>(id, "refsummaries")
          .then((m) => !cancelled && m && setRefSummaries(m))
          .catch(() => undefined);

        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
        const loading = pdfjs.getDocument({
          url: api.pdfUrl(id),
          // Decoders and data pdf.js loads on demand (scanned/JBIG2 images, fonts the PDF doesn't
          // embed, CJK character maps, colour profiles); copied to public/pdfjs/ on install.
          wasmUrl: "/pdfjs/wasm/",
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          iccUrl: "/pdfjs/iccs/",
        });
        task = loading;
        doc = await loading.promise;
        if (cancelled) return;
        const s: PageSize[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
          s.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) return;
        setPdf(doc);
        setSizes(s);

        if (meta.hasText && (meta.textVersion ?? 1) >= TEXT_VERSION) {
          setTextReady(true);
        } else {
          // Text stored by an older version is extracted again (once). A page whose prose changed much (figure
          // text, often invisible, left out) loses its translation too: it was made from that text.
          const again = meta.hasText;
          const before = again ? await api.getData.text(id).catch(() => [] as string[]) : [];
          const body = await bodyFontSize(doc);
          const texts: string[] = [];
          for (let i = 1; i <= doc.numPages; i++) {
            setExtracting(`텍스트 추출 ${i}/${doc.numPages}`);
            const tc = await (await doc.getPage(i)).getTextContent();
            texts.push(pageTextOf(tc.items.filter((it) => "str" in it) as RawItem[], body));
          }
          if (cancelled) return;
          await api.putData(id, "text", texts);
          if (again) {
            const saved = await api.getData.translations(id).catch(() => ({}) as Record<string, string>);
            const flat = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
            const changed = texts.flatMap((t, i) => {
              if (!saved[i + 1]) return [];
              const removed = (before[i] ?? "").length - proseOf(t).length;
              if (removed >= 300 || removed > (before[i] ?? "").length * 0.2) return [i + 1];
              // Or its sentences no longer read as they did (a caption moved out of a sentence).
              const prose = flat(proseOf(t));
              const segs = parseAligned(saved[i + 1]) ?? [];
              const lost = segs.filter((g) => flat(g.s) && !prose.includes(flat(g.s))).length;
              return lost >= 3 && lost >= segs.length * 0.1 ? [i + 1] : [];
            });
            if (changed.length) forgetTranslations.current(changed);
            setExtracting(null);
            setTextReady(true);
            return;
          }
          const info = (await doc.getMetadata().catch(() => null))?.info as
            { Title?: string; Author?: string } | undefined;
          const pdfTitle = info?.Title?.trim();
          const patch: Partial<PaperMeta> = { pages: doc.numPages };
          // A title you typed, Zotero's, or a looked-up one is better than what is written in the PDF file.
          const known = isFixedTitle(meta.titleSource) || meta.titleSource === "lookup";
          if (
            pdfTitle &&
            !known &&
            pdfTitle.length > 5 &&
            !/^(untitled|microsoft word|\(?anonymous\)?$)/i.test(pdfTitle) &&
            !isPlaceholderTitle(pdfTitle, "")
          ) {
            patch.title = pdfTitle;
            patch.titleSource = "pdf";
          }
          const pdfAuthor = info?.Author?.trim();
          if (
            pdfAuthor &&
            !(known && meta.authors) &&
            pdfAuthor.length > 2 &&
            !/anonymous|unknown/i.test(pdfAuthor)
          )
            patch.authors = pdfAuthor.slice(0, 300);
          const updated = await api.updatePaper(id, patch).catch(() => null);
          if (updated && !cancelled) setPaper(updated);
          if (texts.every((t) => !t))
            setError(
              "이 PDF에서 텍스트를 찾지 못했어요(스캔본일 수 있음). 그림 설명 기능만 사용할 수 있어요.",
            );
          setExtracting(null);
          setTextReady(true);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [id]);

  // Reference list (parsed on the server from the extracted text).
  useEffect(() => {
    if (!textReady) return;
    api
      .references(id)
      .then(setReferences)
      .catch(() => setReferences({ style: "none", items: [] }));
  }, [textReady, id]);

  // Fit width on first load.
  useEffect(() => {
    if (fitDone || sizes.length === 0 || !scrollRef.current) return;
    const avail = scrollRef.current.clientWidth - 64;
    const fit = Math.max(0.5, Math.min(2, avail / sizes[0].width));
    setScale(Math.round(fit * 100) / 100);
    setFitDone(true);
  }, [sizes, fitDone]);

  const clearChatSeed = useCallback(() => setChatSeed(null), []);

  // History is mirrored in a ref so saves happen outside state updaters (which may run twice in dev).
  const historyRef = useRef<ExplanationEntry[]>([]);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);
  // ---------- freehand drawing ----------
  const [drawTool, setDrawTool] = useState<DrawTool | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const strokesRef = useRef<Stroke[]>([]);
  const undoStack = useRef<{ add: Stroke[]; remove: Stroke[] }[]>([]);
  const redoStack = useRef<{ add: Stroke[]; remove: Stroke[] }[]>([]);
  const [, setHistoryTick] = useState(0);
  const strokeSave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    api
      .getDoc<Stroke[]>(id, "drawings")
      .then((d) => {
        strokesRef.current = d ?? [];
        setStrokes(d ?? []);
      })
      .catch(() => undefined);
  }, [id]);
  const applyStrokes = (
    change: { add: Stroke[]; remove: Stroke[] },
    record: "undo" | "redo" | "new",
  ) => {
    const removeIds = new Set(change.remove.map((s) => s.id));
    const next = [
      ...strokesRef.current.filter((s) => !removeIds.has(s.id)),
      ...change.add,
    ];
    strokesRef.current = next;
    setStrokes(next);
    const inverse = { add: change.remove, remove: change.add };
    if (record === "new") {
      undoStack.current.push(inverse);
      redoStack.current = [];
    } else if (record === "undo") redoStack.current.push(inverse);
    else undoStack.current.push(inverse);
    setHistoryTick((t) => t + 1);
    if (strokeSave.current) clearTimeout(strokeSave.current);
    strokeSave.current = setTimeout(
      () =>
        void api
          .putDoc(id, "drawings", strokesRef.current)
          .catch(() => undefined),
      500,
    );
  };
  const undoStroke = () => {
    const c = undoStack.current.pop();
    if (c) applyStrokes(c, "undo");
  };
  const redoStroke = () => {
    const c = redoStack.current.pop();
    if (c) applyStrokes(c, "redo");
  };
  const strokesByPage = useMemo(() => {
    const m = new Map<number, Stroke[]>();
    for (const s of strokes) m.set(s.page, [...(m.get(s.page) ?? []), s]);
    return m;
  }, [strokes]);

  const saveHighlights = (next: Highlight[]) => {
    highlightsRef.current = next;
    setHighlights(next);
    void api.putDoc(id, "highlights", next).catch(() => undefined);
  };
  const updateHighlight = (hid: string, patch: Partial<Highlight>) =>
    saveHighlights(
      highlightsRef.current.map((h) => (h.id === hid ? { ...h, ...patch } : h)),
    );
  const deleteHighlight = (hid: string) => {
    saveHighlights(highlightsRef.current.filter((h) => h.id !== hid));
    setHlPopover(null);
  };
  const saveRefSummary = (key: string, text: string) =>
    setRefSummaries((m) => {
      const next = { ...m, [key]: text };
      queueMicrotask(
        () => void api.putDoc(id, "refsummaries", next).catch(() => undefined),
      );
      return next;
    });

  const saveHistory = (next: ExplanationEntry[]) => {
    historyRef.current = next;
    setHistory(next);
    void api.putData(id, "explanations", next).catch(() => undefined);
  };

  const registerEl = useCallback((n: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(n, el);
    else pageEls.current.delete(n);
  }, []);

  // Track which pages are near the viewport (render them) and the current page.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || sizes.length === 0) return;
    const near = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
          }
          return next;
        });
      },
      { root, rootMargin: "800px 0px" },
    );
    pageEls.current.forEach((el) => near.observe(el));
    return () => near.disconnect();
  }, [sizes, scale]);

  const onScroll = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const mid = root.scrollTop + root.clientHeight * 0.35;
    let current = 1;
    pageEls.current.forEach((el, n) => {
      if (el.offsetTop <= mid) current = Math.max(current, n);
    });
    setPage((p) => (p === current ? p : current));
  }, []);

  useEffect(() => {
    if (!restoredRef.current) return;
    const t = setTimeout(
      () => void api.updatePaper(id, { lastPage: page }).catch(() => undefined),
      800,
    );
    return () => clearTimeout(t);
  }, [page, id]);

  const jump = useCallback((n: number, smooth = true) => {
    const el = pageEls.current.get(n);
    if (el && scrollRef.current)
      scrollRef.current.scrollTo({
        top: el.offsetTop - 12,
        behavior: smooth ? "smooth" : "auto",
      });
  }, []);

  const jumpTo = (t: { page: number; y: number }) => {
    const el = pageEls.current.get(t.page);
    if (!el || !scrollRef.current) return;
    scrollRef.current.scrollTo({
      top: Math.max(0, el.offsetTop + t.y * el.offsetHeight - 80),
      behavior: "smooth",
    });
    setLinkPreview(null);
  };

  /** Link annotation under the pointer (loaded lazily per page). */
  const linkUnder = (
    clientX: number,
    clientY: number,
    pageEl: HTMLElement | null,
  ): LinkArea | null => {
    if (!pageEl || !pdf) return null;
    const n = Number(pageEl.dataset.page);
    const links = linksRef.current.get(n);
    if (!links) {
      void loadLinks(pdf, n).then((l) => linksRef.current.set(n, l));
      return null;
    }
    const pb = pageEl.getBoundingClientRect();
    return linkAt(
      links,
      (clientX - pb.left) / pb.width,
      (clientY - pb.top) / pb.height,
    );
  };

  const previewPos = (clientX: number, clientY: number) => {
    const cr = contentRef.current!.getBoundingClientRect();
    return {
      top: clientY - cr.top + 16,
      left: Math.max(8, Math.min(cr.width - 470, clientX - cr.left - 230)),
    };
  };

  // Hovering an internal link (e.g. "Figure 3", "Section 2", "(4)") shows where it points.
  const onPointerMove = (e: React.MouseEvent) => {
    if (capture || e.buttons) return;
    const h = hoverRef.current;
    const target = e.target as HTMLElement;
    if (target.closest("[data-link-preview]")) return;
    const link = linkUnder(
      e.clientX,
      e.clientY,
      target.closest<HTMLElement>(".reader-page"),
    );
    const usable =
      link && (link.url || (link.dest && !link.cite)) ? link : null;
    if (scrollRef.current)
      scrollRef.current.style.cursor =
        usable || (link?.cite ?? false) ? "pointer" : "";
    if (usable === h.link) return;
    h.link = usable;
    if (h.timer) clearTimeout(h.timer);
    const { clientX, clientY } = e;
    h.timer = setTimeout(
      async () => {
        if (!usable) {
          if (!h.inPreview) setLinkPreview((p) => (p?.pinned ? p : null));
          return;
        }
        if (!usable.dest || !pdf) return;
        const t = await resolveDest(
          pdf,
          usable.dest,
          mentionAt(clientX, clientY)?.label ?? "링크 위치",
        );
        if (t && hoverRef.current.link === usable)
          setLinkPreview((p) =>
            p?.pinned
              ? p
              : { target: t, ...previewPos(clientX, clientY), pinned: false },
          );
      },
      usable ? 350 : 300,
    );
  };

  // Restore last read page once pages are laid out.
  useEffect(() => {
    if (restoredRef.current || !fitDone || !paper) return;
    restoredRef.current = true;
    // ?page=N (e.g. from a full-text search hit) wins over the last page read.
    const asked = Number(new URLSearchParams(window.location.search).get("page"));
    const target = Number.isInteger(asked) && asked >= 1 ? asked : paper.lastPage;
    restoredAt.current = { page: target || 1, at: Date.now() };
    if (target > 1) requestAnimationFrame(() => jump(target, false));
  }, [fitDone, paper, jump]);

  // A paper that already has translated pages opens with the translation shown (once per visit:
  // closing it keeps it closed until the paper is opened again).
  const hasSavedTranslation = Object.keys(tr.saved).length > 0;
  const autoShownRef = useRef(false);
  useEffect(() => {
    if (autoShownRef.current || !hasSavedTranslation || !fitDone || !restoredAt.current || translateMode) return;
    autoShownRef.current = true;
    // Right after the restore, `page` hasn't caught up with the restored page yet.
    const r = restoredAt.current;
    toggleTranslateMode(true, undefined, Date.now() - r.at < 2000 ? r.page : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once when both the pages and the saved translations are in
  }, [hasSavedTranslation, fitDone, translateMode]);

  /** Fit pages to the width; in translation mode, page and translation share it. */
  const fitScale = (twoColumnsWanted: boolean) => {
    const twoColumns = twoColumnsWanted && layout !== "only";
    if (!scrollRef.current || sizes.length === 0) return scale;
    const avail =
      scrollRef.current.clientWidth - 48 - (twoColumns ? 16 + 76 : 64);
    const fit = (twoColumns ? avail / 2 : avail) / sizes[0].width;
    return Math.round(Math.max(0.5, Math.min(2, fit)) * 100) / 100;
  };
  // ---- linking translated sentences ↔ source sentences ----
  const segsOf = (p: number) => parseAligned(tr.live[p] ?? tr.saved[p]);
  /** Highlights (yours and AI) shown on the translated sentences of page p. */
  const marksOf = (p: number) =>
    segMarks(
      segsOf(p),
      highlightsByPage.get(p) ?? NO_HIGHLIGHTS,
      auto.picks[p],
      settings.autoHighlightSet,
      settings.autoHighlightShow,
    );
  const linkFromTranslation = (p: number, idx: number | null, pin: boolean) => {
    if (idx === null) {
      setSync((cur) => (cur?.pinned ? cur : null));
      return;
    }
    const el = pageEls.current.get(p);
    const segs = segsOf(p);
    const index = el ? pageIndex(el) : null;
    if (!el || !segs || !index) return;
    const range = locateSegments(index, segs)[idx];
    setSync({
      page: p,
      idx,
      pinned: pin,
      rects: range ? rectsFor(el, index, range) : [],
    });
  };
  /** Source text position → its translated sentence (highlight both, scroll the translation to it). */
  const linkFromSource = (pageEl: HTMLElement, node: Node, offset: number) => {
    const p = Number(pageEl.dataset.page);
    const segs = segsOf(p);
    const index = pageIndex(pageEl);
    if (!segs || !index) return false;
    const at = indexOfPosition(index, node, offset);
    if (at === null) return false;
    const located = locateSegments(index, segs);
    const idx = located.findIndex((r) => r && at >= r[0] && at < r[1]);
    if (idx < 0) return false;
    setSync({
      page: p,
      idx,
      pinned: true,
      rects: rectsFor(pageEl, index, located[idx]!),
    });
    const sc = document.querySelector<HTMLElement>(`[data-tr-scroll="${p}"]`);
    const span = sc?.querySelector<HTMLElement>(`[data-seg="${idx}"]`);
    if (sc && span)
      sc.scrollTo({
        top: Math.max(0, span.offsetTop - sc.clientHeight / 3),
        behavior: "smooth",
      });
    return true;
  };

  // Auto translate: pages near the viewport get translated as you scroll (translation mode, "자동" on).
  useEffect(() => {
    if (
      !translateMode ||
      !(settings.autoTranslate || overlayMode) ||
      !textReady
    )
      return;
    const slots = Math.max(1, settings.translateConcurrency) - tr.busy.size;
    if (slots <= 0) return;
    const todo = [...visible]
      .sort((a, b) => Math.abs(a - page) - Math.abs(b - page))
      .filter((p) => !tr.saved[p] && !tr.busy.has(p) && !tr.errors[p])
      .slice(0, slots);
    if (!todo.length) return;
    const t = setTimeout(() => todo.forEach((p) => void tr.translate(p)), 0);
    return () => clearTimeout(t);
  }, [
    translateMode,
    settings.autoTranslate,
    overlayMode,
    settings.translateConcurrency,
    textReady,
    visible,
    page,
    tr,
  ]);

  // ---- in-document search ----
  const searchTotal = search.counts.reduce((a, b) => a + b, 0);
  /** Global match index → [page, nth on that page]. */
  const matchAt = (g: number): [number, number] | null => {
    let left = g;
    for (let i = 0; i < search.counts.length; i++) {
      if (left < search.counts[i]) return [i + 1, left];
      left -= search.counts[i];
    }
    return null;
  };
  const runSearch = async (query: string) => {
    if (!pageTextsRef.current)
      pageTextsRef.current = await api.getData.text(id).catch(() => []);
    const counts = countMatches(pageTextsRef.current ?? [], query);
    // Start from the first match at or after the current page.
    let cur = 0;
    for (let p = 1, acc = 0; p <= counts.length; acc += counts[p - 1], p++) {
      if (p >= page && counts[p - 1] > 0) {
        cur = acc;
        break;
      }
    }
    setSearch((s) => ({ ...s, query, counts, cur }));
    const first = counts.findIndex((c, i) => c > 0 && i + 1 >= page);
    if (first >= 0) jump(first + 1);
  };
  const stepSearch = (dir: 1 | -1) => {
    if (!searchTotal) return;
    const cur = (search.cur + dir + searchTotal) % searchTotal;
    setSearch((s) => ({ ...s, cur }));
    const at = matchAt(cur);
    if (at && at[0] !== page) jump(at[0]);
  };
  // Draw match boxes on rendered pages; scroll the active one into view.
  useEffect(() => {
    if (!search.open || search.query.trim().length < 2) {
      const t = setTimeout(() => setSearchRects(new Map()), 0);
      return () => clearTimeout(t);
    }
    const q = search.query;
    const active = matchAt(search.cur);
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const draw = () => {
      const next = new Map<
        number,
        { rects: Highlight["rects"]; active: boolean }[]
      >();
      let missing = false;
      for (const p of visible) {
        if (!search.counts[p - 1]) continue;
        const el = pageEls.current.get(p);
        const index = el ? pageIndex(el) : null;
        if (!el || !index) {
          missing = true;
          continue;
        }
        const list: { rects: Highlight["rects"]; active: boolean }[] = [];
        let from = 0;
        for (let n = 0; n < search.counts[p - 1]; n++) {
          const r = findSentence(index, q, from);
          if (!r || r[0] < from) break;
          list.push({
            rects: rectsFor(el, index, r),
            active: !!active && active[0] === p && active[1] === n,
          });
          from = r[1];
        }
        next.set(p, list);
      }
      setSearchRects(next);
      const hit = active && next.get(active[0])?.[active[1]];
      const el = active && pageEls.current.get(active[0]);
      if (hit && el && scrollRef.current && hit.rects[0]) {
        const y =
          el.offsetTop +
          hit.rects[0].y * el.offsetHeight -
          scrollRef.current.clientHeight / 3;
        scrollRef.current.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
      } else if ((missing || !hit) && tries++ < 6)
        timer = setTimeout(draw, 350);
    };
    timer = setTimeout(draw, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- redraw on search/scale changes, not on every scroll
  }, [search.open, search.query, search.cur, search.counts, scale]);

  // Title, authors and year, once per open, when the title is just a file name / publisher id, was
  // guessed from page 1, or authors are missing: arXiv id → lookup; else the title line on page 1,
  // confirmed by a lookup when one matches. A title the reader typed is never replaced.
  const lookedUp = useRef(false);
  useEffect(() => {
    if (
      !paper ||
      !textReady ||
      lookedUp.current ||
      isFixedTitle(paper.titleSource)
    )
      return;
    const placeholder = isPlaceholderTitle(paper.title, paper.fileName);
    const guessed = paper.titleSource === "page";
    if (paper.authors !== undefined && !placeholder && !guessed) return;
    lookedUp.current = true;
    void (async () => {
      const arxiv = arxivIdOf(paper.source, paper.fileName, paper.title);
      const pageTitle =
        (placeholder || guessed) && pdf
          ? await titleFromFirstPage(pdf).catch(() => null)
          : null;
      const query = pageTitle ?? (placeholder ? null : paper.title);
      const l =
        arxiv || query
          ? await api
              .lookup({ arxiv, title: arxiv ? null : query })
              .catch(() => null)
          : null;
      // Only trust a lookup about this paper: found by its arXiv id, or by a matching title.
      const trusted = !!(
        l?.found &&
        l.title &&
        (arxiv || (query && sameTitle(l.title, query)))
      );
      const patch: Partial<PaperMeta> = {};
      if (trusted && l?.title) {
        patch.title = l.title;
        patch.titleSource = "lookup";
        const names = l.authors;
        patch.authors =
          names.length > 3
            ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}명`
            : names.join(", ");
        patch.year = l.year;
        if (l.citationCount != null) patch.citations = l.citationCount;
      } else {
        if (pageTitle && pageTitle !== paper.title) {
          patch.title = pageTitle;
          patch.titleSource = "page";
        }
        // Authors from an earlier, unverified guess are dropped rather than shown wrong.
        if (paper.authors === undefined || patch.title) {
          patch.authors = "";
          patch.year = null;
        }
      }
      if (Object.keys(patch).length) setPaper(await api.updatePaper(id, patch));
    })().catch(() => undefined);
  }, [paper, textReady, id, pdf]);

  // AI auto highlight: ask for the current and next page whenever the reader moves.
  useEffect(() => {
    if (
      !settings.autoHighlight ||
      !textReady ||
      !auto.loaded ||
      sizes.length === 0
    )
      return;
    auto.request([page, page + 1].filter((p) => p <= sizes.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- auto.request is stable
  }, [settings.autoHighlight, textReady, auto.loaded, page, sizes.length]);

  // Locate picked sentences in the text layer (fractions, so they survive zoom).
  useEffect(() => {
    if (!settings.autoHighlightShow) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const locate = () => {
      let missing = false;
      setAutoRects((prev) => {
        let next: Map<number, AutoRects[]> | null = null;
        for (const p of visible) {
          const list = auto.picks[p];
          if (!list || prev.get(p)?.length === list.length) continue;
          const el = pageEls.current.get(p);
          const index = el ? pageIndex(el) : null;
          if (!el || !index) {
            missing = true;
            continue;
          }
          next ??= new Map(prev);
          next.set(
            p,
            list.map((pick) => {
              const r = findSentence(index, pick.s);
              return { ...pick, rects: r ? rectsFor(el, index, r) : [] };
            }),
          );
        }
        return next ?? prev;
      });
      if (missing && tries++ < 8) timer = setTimeout(locate, 400);
    };
    timer = setTimeout(locate, 150);
    return () => clearTimeout(timer);
  }, [settings.autoHighlightShow, auto.picks, visible]);

  // "출처 근처로 이동": scroll to the cited sentence and flash it.
  const [flash, setFlash] = useState<{
    page: number;
    rects: Highlight["rects"];
  } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locateSource = (p: number, quote: string) => {
    jump(p);
    let tries = 0;
    const find = () => {
      const el = pageEls.current.get(p);
      const index = el ? pageIndex(el) : null;
      if (!el || !index) {
        if (tries++ < 12) setTimeout(find, 250);
        return;
      }
      // Try the whole sentence, then its first words (PDF text often differs slightly).
      const words = quote.split(/\s+/);
      const range =
        findSentence(index, quote) ??
        findSentence(index, words.slice(0, 12).join(" ")) ??
        findSentence(index, words.slice(0, 6).join(" "));
      if (!range) return;
      const rects = rectsFor(el, index, range);
      if (!rects.length || !scrollRef.current) return;
      scrollRef.current.scrollTo({
        top: Math.max(
          0,
          el.offsetTop +
            rects[0].y * el.offsetHeight -
            scrollRef.current.clientHeight / 3,
        ),
        behavior: "smooth",
      });
      setFlash({ page: p, rects });
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(null), 3500);
    };
    setTimeout(find, 350);
  };

  const jumpToAuto = (page: number, pick: AutoPick) => {
    const hit = autoRects.get(page)?.find((a) => a.s === pick.s);
    const el = pageEls.current.get(page);
    if (!hit?.rects[0] || !el || !scrollRef.current) return jump(page);
    const y = el.offsetTop + hit.rects[0].y * el.offsetHeight - 120;
    scrollRef.current.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
  };

  const setTranslateLayout = (next: TranslateLayout) => {
    const current = page;
    update({ translateLayout: next });
    setSync(null);
    requestAnimationFrame(() => {
      if (!scrollRef.current || sizes.length === 0) return;
      const two = next !== "only";
      const avail = scrollRef.current.clientWidth - 48 - (two ? 16 + 76 : 64);
      const fit = (two ? avail / 2 : avail) / sizes[0].width;
      setScale(Math.round(Math.max(0.5, Math.min(2, fit)) * 100) / 100);
      requestAnimationFrame(() => jump(current, false));
    });
  };

  const scaleBeforeTranslate = useRef<number | null>(null);
  // Zoom the translation view opened at: the side translation shows the chosen text size there and
  // grows / shrinks with the page as you zoom from it.
  const [trBaseScale, setTrBaseScale] = useState(DEFAULT_SCALE);
  const toggleTranslateMode = (on: boolean, translatePage?: number, stayAt?: number) => {
    const current = stayAt ?? page;
    if (on && !translateMode) scaleBeforeTranslate.current = scale;
    setTranslateMode(on);
    if (on) setPanelOpen(false);
    setCards([]);
    setPopup(null);
    requestAnimationFrame(() => {
      // Entering: fit page + translation side by side. Leaving: go back to the previous zoom.
      const fit = fitScale(true);
      if (on) setTrBaseScale(fit);
      setScale(on ? fit : (scaleBeforeTranslate.current ?? fitScale(false)));
      requestAnimationFrame(() => jump(current, false));
    });
    if (
      translatePage &&
      !tr.saved[translatePage] &&
      !tr.busy.has(translatePage)
    )
      void tr.translate(translatePage);
  };

  // Keep the current page in view when zooming.
  const zoomTo = (next: number) => {
    const current = page;
    setScale(next);
    setCards([]);
    setPopup(null);
    requestAnimationFrame(() => jump(current, false));
  };
  const fitPage = () => {
    if (!scrollRef.current || sizes.length === 0) return scale;
    const fit =
      (scrollRef.current.clientHeight - PAGE_GAP * 2) / sizes[0].height;
    return Math.round(Math.max(0.4, Math.min(4, fit)) * 100) / 100;
  };
  useZoomGestures(
    scrollRef,
    contentRef,
    scale,
    (n) => {
      setScale(n);
      setCards([]);
      setPopup(null);
    },
    !!pdf,
  );
  const zoomStep = (dir: 1 | -1) => {
    const i = ZOOMS.findIndex((z) => z >= scale - 0.001);
    const idx = dir > 0 ? (ZOOMS[i] > scale + 0.001 ? i : i + 1) : i - 1;
    zoomTo(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, idx))] ?? scale);
  };

  // Click: highlight or citation under the pointer. Drag: selection popup.
  const onMouseUp = (e: React.MouseEvent) => {
    if (capture || drawTool) return;
    const { clientX, clientY } = e;
    const target = e.target as HTMLElement;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel?.toString().replace(/\s+/g, " ").trim() ?? "";
      const c = contentRef.current;
      if (!c) return;
      const cr = c.getBoundingClientRect();
      if (!sel || sel.rangeCount === 0 || text.length < 2) {
        setPopup(null);
        if (target.closest("[data-popup],[data-popover]")) return;
        const pageEl = target.closest<HTMLElement>(".reader-page");
        if (!pageEl) return;
        if (translateMode) {
          const pos = caretPosition(clientX, clientY);
          if (pos && linkFromSource(pageEl, pos.node, pos.offset)) return;
          setSync(null);
        }
        const pb = pageEl.getBoundingClientRect();
        const pageNo = Number(pageEl.dataset.page);
        const hit = highlightAt(
          highlightsRef.current,
          pageNo,
          (clientX - pb.left) / pb.width,
          (clientY - pb.top) / pb.height,
        );
        const cite = citationAt(clientX, clientY);
        if (cite && references?.items.length) {
          const refs = matchReferences(references.items, cite.snippet);
          if (refs.length) {
            setHlPopover(null);
            setCitePopover({
              refs,
              context: cite.context,
              top: clientY - cr.top + 14,
              left: Math.max(
                8,
                Math.min(cr.width - 436, clientX - cr.left - 200),
              ),
            });
            return;
          }
        }
        const link = linkUnder(clientX, clientY, pageEl);
        if (link?.url && !link.cite) {
          window.open(link.url, "_blank", "noopener,noreferrer");
          return;
        }
        if (link?.dest && pdf) {
          if (hoverRef.current.timer) clearTimeout(hoverRef.current.timer);
          void resolveDest(
            pdf,
            link.dest,
            mentionAt(clientX, clientY)?.label ?? "링크 위치",
          ).then((t) => {
            if (t)
              setLinkPreview({
                target: t,
                ...previewPos(clientX, clientY),
                pinned: true,
              });
          });
          return;
        }
        const mention = mentionAt(clientX, clientY);
        if (mention && pdf) {
          void locateMention(pdf, mention, pageNo).then((t) => {
            if (t)
              setLinkPreview({
                target: t,
                ...previewPos(clientX, clientY),
                pinned: true,
              });
          });
          return;
        }
        setLinkPreview(null);
        if (hit) {
          setCitePopover(null);
          setHlPopover({
            id: hit.id,
            top: clientY - cr.top + 12,
            left: Math.max(
              8,
              Math.min(cr.width - 300, clientX - cr.left - 140),
            ),
            focusNote: false,
          });
        }
        return;
      }
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const pageEl = (
        node instanceof Element ? node : node.parentElement
      )?.closest<HTMLElement>(".reader-page");
      if (!pageEl) return setPopup(null);
      const r = range.getBoundingClientRect();
      if (translateMode)
        linkFromSource(pageEl, range.startContainer, range.startOffset);
      setCitePopover(null);
      setHlPopover(null);
      setPopup({
        text: text.slice(0, 4000),
        page: Number(pageEl.dataset.page),
        top: r.top - cr.top - 44,
        left: Math.max(
          8,
          Math.min(cr.width - 430, r.left - cr.left + r.width / 2 - 215),
        ),
        ranges: rectsFromRange(range, pageEls.current),
      });
    }, 0);
  };

  const addHighlight = (color: HighlightColor, withNote = false) => {
    if (!popup) return;
    if (settings.lastHighlightColor !== color)
      update({ lastHighlightColor: color });
    const created: Highlight[] = popup.ranges
      .filter((pr) => pr.rects.length)
      .map((pr) => ({
        id: crypto.randomUUID(),
        page: pr.page,
        color,
        text: pr.text,
        rects: pr.rects,
        note: "",
        createdAt: new Date().toISOString(),
      }));
    if (!created.length) return;
    saveHighlights([...highlightsRef.current, ...created]);
    window.getSelection()?.removeAllRanges();
    if (withNote)
      setHlPopover({
        id: created[0].id,
        top: popup.top + 88,
        left: popup.left + 60,
        focusNote: true,
      });
    setPopup(null);
  };

  const placeCard = (top: number, left: number) => {
    const w = contentRef.current?.clientWidth ?? 800;
    return {
      top: Math.max(8, top),
      left: Math.max(8, Math.min(w - 396, left)),
    };
  };

  const runCard = async (
    kind: CardState["kind"],
    pageNo: number,
    quote: string,
    pos: { top: number; left: number },
    image?: string,
  ) => {
    const cardId = crypto.randomUUID();
    const ac = new AbortController();
    aborts.current.set(cardId, ac);
    setCards((cs) => [
      ...cs.slice(-2),
      {
        id: cardId,
        kind,
        page: pageNo,
        quote,
        image,
        answer: "",
        loading: true,
        ...placeCard(pos.top, pos.left),
      },
    ]);
    const patch = (p: Partial<CardState>) =>
      setCards((cs) => cs.map((c) => (c.id === cardId ? { ...c, ...p } : c)));
    try {
      const full = await streamAi(
        {
          ...(kind === "translate"
            ? translationEngineFor(settings)
            : engineFor(settings)),
          task: kind === "figure" ? "figure" : kind,
          paperId: id,
          page: pageNo,
          text: quote,
          image,
          lang: settings.lang,
        },
        (t) => patch({ answer: t }),
        ac.signal,
      );
      patch({ loading: false });
      if (!full.includes("[오류]") && full.trim()) {
        const entry: ExplanationEntry = {
          id: cardId,
          kind,
          page: pageNo,
          quote,
          answer: full,
          provider: settings.provider,
          createdAt: new Date().toISOString(),
        };
        saveHistory([entry, ...historyRef.current].slice(0, 500));
      }
    } catch (e) {
      patch({
        loading: false,
        error: ac.signal.aborted ? "중지됨" : (e as Error).message,
      });
    } finally {
      aborts.current.delete(cardId);
    }
  };

  const actOnSelection = (kind: "explain" | "translate") => {
    if (!popup) return;
    const { text, page: p, top, left } = popup;
    setPopup(null);
    window.getSelection()?.removeAllRanges();
    void runCard(kind, p, text, { top: top + 90, left });
  };

  const onCapture = (pageNo: number, dataUrl: string, rect: Rect) => {
    setCapture(false);
    const el = pageEls.current.get(pageNo);
    if (!el || !contentRef.current) return;
    const top = el.offsetTop + rect.y + rect.h + 8;
    const left = el.offsetLeft + rect.x;
    void runCard("figure", pageNo, "", { top, left }, dataUrl);
  };

  const deleteHistory = (hid: string) =>
    saveHistory(historyRef.current.filter((x) => x.id !== hid));

  const highlightsByPage = useMemo(() => {
    const m = new Map<number, Highlight[]>();
    for (const h of highlights) m.set(h.page, [...(m.get(h.page) ?? []), h]);
    return m;
  }, [highlights]);

  const jumpToHighlight = (h: Highlight) => {
    const el = pageEls.current.get(h.page);
    if (!el || !scrollRef.current) return;
    const y = el.offsetTop + (h.rects[0]?.y ?? 0) * el.offsetHeight - 120;
    scrollRef.current.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
    setHlPopover(null);
  };

  const numPages = sizes.length;
  const totalHeight = useMemo(
    () =>
      sizes.reduce(
        (a, s) => a + Math.floor(s.height * scale) + PAGE_GAP,
        PAGE_GAP,
      ),
    [sizes, scale],
  );

  return (
    <div
      {...themeProps(settings)}
      className="reader-root flex h-dvh flex-col bg-[#eef0f3]"
    >
      {/* Toolbar */}
      {/* Never wraps: on a narrower window the buttons drop their labels (names stay as tooltips) so the
          paper title keeps room. */}
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-gray-200 bg-white px-2 whitespace-nowrap lg:gap-2 lg:px-3">
        <button
          type="button"
          aria-label={leftOpen ? "왼쪽 패널 닫기" : "왼쪽 패널 열기"}
          title="내 자료·목차"
          onClick={() => setLeftOpen((v) => !v)}
          className={cn(
            "rounded-lg p-1.5 hover:bg-gray-100",
            leftOpen ? "text-violet-700" : "text-gray-500",
          )}
        >
          <PanelLeft className="size-4" />
        </button>
        <Link
          href="/"
          className="flex items-center gap-2 rounded-lg px-2 py-1 text-gray-700 hover:bg-gray-100"
          title="라이브러리로"
        >
          <EclipseMark className="size-5" />
          <Library className="size-4 2xl:hidden" />
          <span className="text-sm font-semibold max-2xl:hidden">
            라이브러리
          </span>
        </Link>
        <div className="h-5 w-px bg-gray-200 max-lg:hidden" />
        <EditableTitle paper={paper} onSaved={setPaper} />
        {paper && (
          <PaperOrganize paper={paper} onOpen={() => setSaveOpen(true)} />
        )}

        <div className="flex items-center gap-1 rounded-lg border border-gray-200 px-1 text-xs">
          <button
            type="button"
            aria-label="축소"
            onClick={() => zoomStep(-1)}
            className="rounded p-1 hover:bg-gray-100"
          >
            <Minus className="size-3.5" />
          </button>
          <ZoomMenu
            scale={scale}
            onPick={(z) => zoomTo(z)}
            onFitWidth={() => zoomTo(fitScale(translateMode))}
            onFitPage={() => zoomTo(fitPage())}
          />
          <button
            type="button"
            aria-label="확대"
            onClick={() => zoomStep(1)}
            className="rounded p-1 hover:bg-gray-100"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        <form
          className="flex items-center gap-1 rounded-lg border border-gray-200 px-1 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Math.max(
              1,
              Math.min(numPages, Number(pageInput) || page),
            );
            setPageInput(null);
            jump(n);
          }}
        >
          <button
            type="button"
            aria-label="이전 페이지"
            onClick={() => jump(Math.max(1, page - 1))}
            className="rounded p-1 hover:bg-gray-100"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <input
            value={pageInput ?? String(page)}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
            onBlur={() => setPageInput(null)}
            className="w-8 bg-transparent text-center tabular-nums outline-none"
            aria-label="페이지"
          />
          <span className="text-gray-400">/ {numPages || "–"}</span>
          <button
            type="button"
            aria-label="다음 페이지"
            onClick={() => jump(Math.min(numPages, page + 1))}
            className="rounded p-1 hover:bg-gray-100"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </form>

        <button
          type="button"
          title="본문 검색 (Ctrl/⌘ F)"
          aria-label="본문 검색"
          onClick={() => setSearch((s) => ({ ...s, open: !s.open }))}
          className={cn(
            "rounded-lg p-1.5 hover:bg-gray-100",
            search.open ? "text-violet-700" : "text-gray-500",
          )}
        >
          <SearchIcon className="size-4" />
        </button>
        <button
          type="button"
          title="단축키 (?)"
          aria-label="단축키"
          onClick={() => setShowHelp(true)}
          className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 max-lg:hidden"
        >
          <Keyboard className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            setCapture((v) => !v);
            setPopup(null);
          }}
          className={cn(
            "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium",
            capture
              ? "bg-violet-600 text-white"
              : "text-gray-700 hover:bg-gray-100",
          )}
          title="그림·표·수식 영역을 드래그해서 설명 받기"
        >
          <ScanSearch className="size-4" />
          <span className={capture ? "max-md:hidden" : "max-2xl:hidden"}>
            {capture ? "영역을 드래그하세요" : "그림 설명"}
          </span>
        </button>
        <button
          type="button"
          disabled={!textReady}
          onClick={() => toggleTranslateMode(!translateMode)}
          className={cn(
            "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-40",
            translateMode
              ? "bg-violet-600 text-white"
              : "text-gray-700 hover:bg-gray-100",
          )}
          title="페이지 옆에 번역을 나란히 보기"
        >
          <Languages className="size-4" />
          <span className="max-xl:hidden">페이지 번역</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setDrawTool((t) =>
              t ? null : { tool: "pen", color: PEN_COLORS[1], width: 2.4 },
            );
            setCapture(false);
            setPopup(null);
            window.getSelection()?.removeAllRanges();
          }}
          className={cn(
            "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium",
            drawTool
              ? "bg-violet-600 text-white"
              : "text-gray-700 hover:bg-gray-100",
          )}
          title="펜으로 필기하기 (P)"
          aria-pressed={!!drawTool}
        >
          <PenLine className="size-4" />
          <span className="max-2xl:hidden">필기</span>
        </button>
        <AutoHighlightMenu
          on={settings.autoHighlight}
          disabled={!textReady}
          busy={auto.busy.size}
          done={Object.keys(auto.picks).length}
          total={sizes.length}
          set={settings.autoHighlightSet}
          onToggle={() => {
            update({ autoHighlight: !settings.autoHighlight });
            if (settings.autoHighlight) auto.stop();
          }}
          onAll={() =>
            auto.request(
              Array.from({ length: sizes.length }, (_, k) => k + 1),
              false,
            )
          }
          onSet={(v) => update({ autoHighlightSet: v })}
        />
        <div className="h-5 w-px bg-gray-200 max-lg:hidden" />
        <ProviderControls />
        {paper && (
          <ShareMenu
            paper={paper}
            pdf={pdf}
            translations={tr.saved}
            numPages={sizes.length}
          />
        )}
        <button
          type="button"
          aria-label={panelOpen ? "패널 닫기" : "패널 열기"}
          onClick={() => setPanelOpen((v) => !v)}
          className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100"
        >
          {panelOpen ? (
            <PanelRightClose className="size-4" />
          ) : (
            <PanelRightOpen className="size-4" />
          )}
        </button>
      </header>

      <div
        className={cn(
          "flex min-h-0 flex-1",
          settings.panelPosition === "bottom" && panelOpen && "flex-col",
        )}
      >
        {/* Pages */}
        <div className="flex min-h-0 min-w-0 flex-1">
          {leftOpen && (
            <ReaderNav
              paperId={id}
              pdf={pdf}
              page={page}
              onJump={(n) => jump(n)}
              onClose={() => setLeftOpen(false)}
              saved={!!paper?.favorite}
              onSave={() => setSaveOpen(true)}
              onOpenRelated={() => {
                setPanelOpen(true);
                setTab("related");
              }}
            />
          )}
          {search.open && (
            <SearchBar
              query={search.query}
              onQuery={(q) => {
                setSearch((s) => ({ ...s, query: q }));
                void runSearch(q);
              }}
              total={searchTotal}
              current={search.cur}
              onPrev={() => stepSearch(-1)}
              onNext={() => stepSearch(1)}
              onClose={() => setSearch((s) => ({ ...s, open: false }))}
            />
          )}
          <div
            ref={scrollRef}
            onScroll={onScroll}
            onMouseMove={onPointerMove}
            className={cn(
              "relative min-w-0 flex-1 overflow-auto touch-pan-x touch-pan-y",
              capture && "reader-capture",
            )}
          >
            {capture && (
              <div className="sticky top-3 z-20 mx-auto w-fit rounded-full bg-gray-900/85 px-4 py-1.5 text-xs text-white">
                그림·표·수식 영역을 드래그하세요 · Esc로 취소
              </div>
            )}
            {translateMode && (
              <div
                className="sticky top-3 z-30 mx-auto flex w-fit items-center gap-1 rounded-full border border-gray-200 bg-white/95 p-1 text-xs shadow-md backdrop-blur"
                data-translate-layout
              >
                {(
                  [
                    ["dual", "나란히 보기", "원문과 번역된 페이지를 나란히"],
                    ["only", "번역만 보기", "번역된 페이지만"],
                    ["side", "문장별 번역", "문장 단위로 원문과 연결된 번역문"],
                  ] as const
                ).map(([l, label, hint]) => (
                  <button
                    key={l}
                    type="button"
                    title={hint}
                    aria-pressed={layout === l}
                    onClick={() => setTranslateLayout(l)}
                    className={cn(
                      "rounded-full px-3 py-1 font-medium",
                      layout === l
                        ? "bg-gray-900 text-white"
                        : "text-gray-600 hover:bg-gray-100",
                    )}
                  >
                    {label}
                  </button>
                ))}
                {overlayMode && tr.busy.size > 0 && (
                  <span className="flex items-center gap-1 px-2 text-gray-500">
                    <Loader2 className="size-3.5 animate-spin" />{" "}
                    {[...tr.busy].sort((x, y) => x - y).join(", ")}쪽 번역 중
                  </span>
                )}
                <button
                  type="button"
                  aria-label="번역 보기 닫기"
                  onClick={() => toggleTranslateMode(false)}
                  className="rounded-full p-1 text-gray-500 hover:bg-gray-100"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}
            {error && (
              <div className="m-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            )}
            {!pdf ? (
              !error && (
                <div className="flex h-full items-center justify-center gap-2 text-sm text-gray-500">
                  <Loader2 className="size-4 animate-spin" /> PDF 불러오는 중…
                </div>
              )
            ) : (
              <div
                ref={contentRef}
                className="relative mx-auto flex min-w-fit flex-col items-center px-6"
                style={{
                  minHeight: totalHeight,
                  paddingTop: PAGE_GAP,
                  gap: PAGE_GAP,
                  paddingBottom: PAGE_GAP,
                }}
                onMouseUp={onMouseUp}
                onContextMenu={(e) => {
                  // Right-click on selected text: show Eclipse's actions instead of the browser menu.
                  const sel = window.getSelection();
                  const text = sel?.toString().trim() ?? "";
                  if (
                    !sel ||
                    sel.rangeCount === 0 ||
                    text.length < 2 ||
                    !contentRef.current
                  )
                    return;
                  const pageEl = (e.target as HTMLElement).closest<HTMLElement>(
                    ".reader-page",
                  );
                  if (!pageEl) return;
                  e.preventDefault();
                  const cr = contentRef.current.getBoundingClientRect();
                  setPopup({
                    text: text.replace(/\s+/g, " ").slice(0, 4000),
                    page: Number(pageEl.dataset.page),
                    top: e.clientY - cr.top - 48,
                    left: Math.max(
                      8,
                      Math.min(cr.width - 430, e.clientX - cr.left - 40),
                    ),
                    ranges: rectsFromRange(sel.getRangeAt(0), pageEls.current),
                  });
                }}
                onMouseDown={(e) => {
                  if (!(e.target as HTMLElement).closest("[data-popup]"))
                    setPopup(null);
                }}
              >
                {sizes.map((s, i) => (
                  <div key={i + 1} className="flex items-start gap-4">
                    <PdfPage
                      key={i + 1}
                      pdf={pdf}
                      pageNumber={i + 1}
                      size={s}
                      scale={scale}
                      visible={visible.has(i + 1)}
                      captureMode={capture}
                      highlights={highlightsByPage.get(i + 1) ?? NO_HIGHLIGHTS}
                      activeHighlight={hlPopover?.id ?? null}
                      syncRects={
                        translateMode && sync?.page === i + 1
                          ? sync.rects
                          : undefined
                      }
                      flashRects={
                        flash?.page === i + 1 ? flash.rects : undefined
                      }
                      searchRects={searchRects.get(i + 1)}
                      autoSet={settings.autoHighlightSet}
                      autoLabels={settings.autoLabels}
                      autoRects={
                        settings.autoHighlightShow
                          ? autoRects
                              .get(i + 1)
                              ?.filter((x) => settings.autoKinds.includes(x.k))
                          : undefined
                      }
                      overlay={
                        <>
                          {onlyMode && (
                            <TranslatedPage
                              pdf={pdf}
                              pageNumber={i + 1}
                              width={Math.floor(s.width * scale)}
                              height={Math.floor(s.height * scale)}
                              scale={scale}
                              visible={visible.has(i + 1)}
                              translation={tr.live[i + 1] ?? tr.saved[i + 1]}
                              busy={tr.busy.has(i + 1)}
                              error={tr.errors[i + 1]}
                              onTranslate={() => void tr.translate(i + 1, true)}
                              className="absolute inset-0 z-[3] overflow-hidden bg-white"
                              marks={marksOf(i + 1)}
                            />
                          )}
                          <DrawingLayer
                            page={i + 1}
                            width={s.width}
                            height={s.height}
                            strokes={strokesByPage.get(i + 1) ?? NO_STROKES}
                            tool={drawTool}
                            onAdd={(st) =>
                              applyStrokes({ add: [st], remove: [] }, "new")
                            }
                            onErase={(ids) =>
                              applyStrokes(
                                {
                                  add: [],
                                  remove: strokesRef.current.filter((x) =>
                                    ids.includes(x.id),
                                  ),
                                },
                                "new",
                              )
                            }
                          />
                        </>
                      }
                      onCapture={onCapture}
                      registerEl={registerEl}
                      aside={
                        !translateMode && textReady ? (
                          <PageSideTab
                            batch={tr.batch}
                            onTranslatePage={() =>
                              toggleTranslateMode(true, i + 1)
                            }
                            onTranslateAll={() => {
                              toggleTranslateMode(true);
                              void tr.translateAll(sizes.length, i + 1);
                            }}
                          />
                        ) : null
                      }
                    />
                    {dualMode && (
                      <TranslatedPage
                        pdf={pdf}
                        pageNumber={i + 1}
                        width={Math.floor(s.width * scale)}
                        height={Math.floor(s.height * scale)}
                        scale={scale}
                        visible={visible.has(i + 1)}
                        translation={tr.live[i + 1] ?? tr.saved[i + 1]}
                        busy={tr.busy.has(i + 1)}
                        error={tr.errors[i + 1]}
                        onTranslate={() => void tr.translate(i + 1, true)}
                        activeSeg={sync?.page === i + 1 ? sync.idx : null}
                        marks={marksOf(i + 1)}
                        onSeg={(idx, pin) =>
                          linkFromTranslation(i + 1, idx, pin)
                        }
                      />
                    )}
                    {sideBySide && (
                      <TranslationPane
                        page={i + 1}
                        numPages={sizes.length}
                        width={Math.floor(s.width * scale)}
                        height={Math.floor(s.height * scale)}
                        zoom={scale / trBaseScale}
                        text={tr.live[i + 1] ?? tr.saved[i + 1]}
                        busy={tr.busy.has(i + 1)}
                        error={tr.errors[i + 1]}
                        batch={tr.batch}
                        fontSize={
                          settings.separateTranslationSize
                            ? settings.translationFontSize
                            : settings.fontSize
                        }
                        onTranslate={() => void tr.translate(i + 1, true)}
                        onTranslateAll={() =>
                          void tr.translateAll(sizes.length, i + 1)
                        }
                        onStopAll={tr.stopAll}
                        onFontSize={(n) =>
                          update(
                            settings.separateTranslationSize
                              ? { translationFontSize: n }
                              : { fontSize: n },
                          )
                        }
                        onClose={() => toggleTranslateMode(false)}
                        autoTranslate={settings.autoTranslate}
                        onAutoTranslate={(on) => update({ autoTranslate: on })}
                        activeSeg={sync?.page === i + 1 ? sync.idx : null}
                        marks={marksOf(i + 1)}
                        onSegHover={(idx) =>
                          linkFromTranslation(i + 1, idx, false)
                        }
                        onSegClick={(idx) =>
                          linkFromTranslation(i + 1, idx, true)
                        }
                      />
                    )}
                  </div>
                ))}
                {popup && (
                  <div
                    data-popup
                    className="absolute z-30 flex items-center gap-0.5 rounded-xl border border-gray-200 bg-white p-1 text-xs shadow-lg"
                    style={{ top: popup.top, left: popup.left }}
                  >
                    <div
                      className="flex items-center gap-1 px-1.5"
                      role="group"
                      aria-label="하이라이트"
                    >
                      {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map(
                        (col) => (
                          <button
                            key={col}
                            type="button"
                            title={`${HIGHLIGHT_COLORS[col].label} 하이라이트`}
                            aria-label={`${HIGHLIGHT_COLORS[col].label} 하이라이트`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => addHighlight(col)}
                            className="size-4 rounded-full ring-1 ring-black/10 transition-transform hover:scale-125"
                            style={{ background: HIGHLIGHT_COLORS[col].dot }}
                          />
                        ),
                      )}
                    </div>
                    <PopupButton
                      icon={StickyNote}
                      label="메모"
                      onClick={() => addHighlight("yellow", true)}
                    />
                    <span className="mx-0.5 h-4 w-px bg-gray-200" />
                    <PopupButton
                      icon={Sparkles}
                      label="설명"
                      onClick={() => actOnSelection("explain")}
                    />
                    <PopupButton
                      icon={Languages}
                      label="번역"
                      onClick={() => actOnSelection("translate")}
                    />
                    <PopupButton
                      icon={MessageSquare}
                      label="질문하기"
                      onClick={() => {
                        setChatSeed(popup.text);
                        setPanelOpen(true);
                        setTab("summary");
                        setPopup(null);
                      }}
                    />
                    <PopupButton
                      icon={Copy}
                      label="복사"
                      onClick={() => {
                        void navigator.clipboard.writeText(popup.text);
                        setPopup(null);
                      }}
                    />
                  </div>
                )}
                {cards.map((c) => (
                  <AnswerCard
                    key={c.id}
                    card={c}
                    onStop={() => aborts.current.get(c.id)?.abort()}
                    onClose={() => {
                      aborts.current.get(c.id)?.abort();
                      setCards((cs) => cs.filter((x) => x.id !== c.id));
                    }}
                  />
                ))}
                {citePopover && (
                  <div
                    data-popover
                    className="absolute z-40 max-h-[70vh] w-[420px] max-w-[calc(100vw-32px)] space-y-2 overflow-y-auto rounded-2xl border border-gray-200 bg-[#f7f7f9] p-2 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.35)]"
                    style={{ top: citePopover.top, left: citePopover.left }}
                    onMouseDown={(e) => e.stopPropagation()}
                    onMouseUp={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center px-1 text-xs text-gray-500">
                      인용된 논문 {citePopover.refs.length}편
                      <button
                        type="button"
                        aria-label="닫기"
                        onClick={() => setCitePopover(null)}
                        className="ml-auto rounded p-1 hover:bg-gray-200"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                    {citePopover.refs.map((r, i) => (
                      <CitationCard
                        key={`${r.label}-${i}`}
                        paperId={id}
                        reference={r}
                        context={citePopover.context}
                        summary={
                          refSummaries[
                            r.arxivId ?? r.doi ?? r.title ?? r.text.slice(0, 80)
                          ]
                        }
                        onSummary={saveRefSummary}
                        defaultOpen={citePopover.refs.length <= 2 || i === 0}
                      />
                    ))}
                  </div>
                )}
                {linkPreview && pdf && (
                  <LinkPreview
                    pdf={pdf}
                    target={linkPreview.target}
                    top={linkPreview.top}
                    left={linkPreview.left}
                    pinned={linkPreview.pinned}
                    onJump={jumpTo}
                    onClose={() => setLinkPreview(null)}
                    onHover={(inside) => {
                      hoverRef.current.inPreview = inside;
                      if (!inside && !linkPreview.pinned) setLinkPreview(null);
                    }}
                  />
                )}
                {hlPopover && (
                  <HighlightEditor
                    highlight={
                      highlights.find((x) => x.id === hlPopover.id) ?? null
                    }
                    top={hlPopover.top}
                    left={hlPopover.left}
                    focusNote={hlPopover.focusNote}
                    onUpdate={updateHighlight}
                    onDelete={deleteHighlight}
                    onClose={() => setHlPopover(null)}
                  />
                )}
              </div>
            )}
            {extracting && (
              <div className="fixed bottom-4 left-4 z-40 flex items-center gap-2 rounded-full bg-gray-900/85 px-3 py-1.5 text-xs text-white">
                <Loader2 className="size-3.5 animate-spin" /> {extracting}
              </div>
            )}
          </div>
        </div>

        {/* Right panel or its icon rail */}
        {panelOpen ? (
          <SidePanel
            paperId={id}
            tab={tab}
            onTab={setTab}
            page={page}
            numPages={numPages}
            textReady={textReady}
            history={history}
            onDeleteHistory={deleteHistory}
            onJump={(n) => jump(n)}
            chatSeed={chatSeed}
            onChatSeedUsed={clearChatSeed}
            summaryState={summaryState}
            chatState={chatState}
            highlights={highlights}
            onUpdateHighlight={updateHighlight}
            onDeleteHighlight={deleteHighlight}
            onJumpHighlight={(h) => jumpToHighlight(h)}
            onLocateSource={locateSource}
            autoOn={settings.autoHighlight}
            autoPicks={auto.picks}
            autoBusy={auto.busy}
            onAutoToggle={() =>
              update({ autoHighlight: !settings.autoHighlight })
            }
            onAutoAll={() => {
              if (!settings.autoHighlight) update({ autoHighlight: true });
              auto.request(
                Array.from({ length: sizes.length }, (_, i) => i + 1),
                false,
              );
            }}
            onAutoRegenerate={() => {
              setAutoRects(new Map());
              void auto.regenerate().then(() => auto.request([page, page + 1]));
            }}
            onJumpAuto={jumpToAuto}
            onDeleteAuto={auto.remove}
            paperTitle={paper?.title ?? "논문"}
            references={references}
            refSummaries={refSummaries}
            onRefSummary={saveRefSummary}
            position={settings.panelPosition}
            onTogglePosition={() =>
              update({
                panelPosition:
                  settings.panelPosition === "right" ? "bottom" : "right",
              })
            }
          />
        ) : (
          <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-l border-gray-200 bg-white py-2">
            {PANEL_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                title={t.label}
                aria-label={t.label}
                onClick={() => {
                  setTab(t.id);
                  setPanelOpen(true);
                }}
                className="rounded-lg p-2 text-gray-500 hover:bg-gray-100"
              >
                <t.icon className="size-4" />
              </button>
            ))}
          </nav>
        )}
      </div>
      <ShortcutKeys
        onKey={(e) => {
          const mod = e.ctrlKey || e.metaKey;
          const k = e.key;
          if (mod && (k === "=" || k === "+")) return (zoomStep(1), true);
          if (mod && k === "-") return (zoomStep(-1), true);
          if (mod && k === "0") return (zoomTo(fitScale(translateMode)), true);
          if (mod && (k === "f" || k === "F"))
            return (setSearch((s) => ({ ...s, open: true })), true);
          if (mod && drawTool && (k === "z" || k === "Z"))
            return (e.shiftKey ? redoStroke() : undoStroke(), true);
          if (mod && drawTool && (k === "y" || k === "Y"))
            return (redoStroke(), true);
          if (mod) return false;
          if (k === "?") return (setShowHelp(true), true);
          if ((k === "p" || k === "P") && !popup)
            return (
              setDrawTool((t) =>
                t ? null : { tool: "pen", color: PEN_COLORS[1], width: 2.4 },
              ),
              true
            );
          if (popup) {
            const colors: HighlightColor[] = [
              "yellow",
              "green",
              "blue",
              "pink",
              "purple",
            ];
            if (/^[1-5]$/.test(k))
              return (addHighlight(colors[Number(k) - 1]), true);
            if (k === "h" || k === "H")
              return (addHighlight(settings.lastHighlightColor), true);
            if (k === "t" || k === "T")
              return (actOnSelection("translate"), true);
            if (k === "e" || k === "E")
              return (actOnSelection("explain"), true);
            if (k === "m" || k === "M")
              return (addHighlight(settings.lastHighlightColor, true), true);
          }
          if (k === "ArrowRight" || (k === "ArrowDown" && e.shiftKey))
            return (jump(Math.min(numPages, page + 1)), true);
          if (k === "ArrowLeft" || (k === "ArrowUp" && e.shiftKey))
            return (jump(Math.max(1, page - 1)), true);
          if (k === "Home" && e.shiftKey) return (jump(1), true);
          if (k === "End" && e.shiftKey) return (jump(numPages), true);
          return false;
        }}
      />
      {showHelp && <ShortcutHelp onClose={() => setShowHelp(false)} />}
      {saveOpen && paper && (
        <SaveToLibraryDialog
          paper={paper}
          onClose={() => setSaveOpen(false)}
          onSaved={setPaper}
        />
      )}
      {drawTool && (
        <DrawPalette
          tool={drawTool}
          onTool={setDrawTool}
          canUndo={undoStack.current.length > 0}
          canRedo={redoStack.current.length > 0}
          onUndo={undoStroke}
          onRedo={redoStroke}
          onClearPage={() => {
            const mine = strokesRef.current.filter((x) => x.page === page);
            if (
              mine.length &&
              confirm(
                `${page}쪽의 필기 ${mine.length}개를 지울까요? (실행 취소 가능)`,
              )
            )
              applyStrokes({ add: [], remove: mine }, "new");
          }}
          onClose={() => setDrawTool(null)}
        />
      )}
      <EscapeHandler
        onEscape={() => {
          if (capture) return setCapture(false);
          if (drawTool) return setDrawTool(null);
          if (search.open) return setSearch((s) => ({ ...s, open: false }));
          setPopup(null);
          setCitePopover(null);
          setHlPopover(null);
        }}
      />
    </div>
  );
}

function PopupButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof Sparkles;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex items-center gap-1 rounded-lg px-2 py-1.5 font-medium text-gray-700 hover:bg-violet-50 hover:text-violet-700"
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}

function EscapeHandler({ onEscape }: { onEscape: () => void }) {
  const ref = useRef(onEscape);
  useEffect(() => {
    ref.current = onEscape;
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && ref.current();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  return null;
}

const NO_HIGHLIGHTS: Highlight[] = [];
const NO_STROKES: Stroke[] = [];

function HighlightEditor({
  highlight: h,
  top,
  left,
  focusNote,
  onUpdate,
  onDelete,
  onClose,
}: {
  highlight: Highlight | null;
  top: number;
  left: number;
  focusNote: boolean;
  onUpdate: (id: string, patch: Partial<Highlight>) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  if (!h) return null;
  return (
    <div
      data-popover
      className="absolute z-40 w-[300px] rounded-xl border border-gray-200 bg-white p-3 shadow-lg"
      style={{ top, left }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-1.5">
        {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((col) => (
          <button
            key={col}
            type="button"
            aria-label={`${HIGHLIGHT_COLORS[col].label}로 변경`}
            onClick={() => onUpdate(h.id, { color: col })}
            className={cn(
              "size-5 rounded-full ring-1 ring-black/10",
              h.color === col && "ring-2 ring-gray-800 ring-offset-1",
            )}
            style={{ background: HIGHLIGHT_COLORS[col].dot }}
          />
        ))}
        <button
          type="button"
          onClick={() => onDelete(h.id)}
          className="ml-auto rounded-md px-2 py-1 text-xs text-gray-500 hover:bg-red-50 hover:text-red-600"
        >
          삭제
        </button>
        <button
          type="button"
          aria-label="닫기"
          onClick={onClose}
          className="rounded p-1 text-gray-500 hover:bg-gray-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <textarea
        key={h.id}
        autoFocus={focusNote}
        defaultValue={h.note}
        onBlur={(e) =>
          e.target.value !== h.note && onUpdate(h.id, { note: e.target.value })
        }
        placeholder="메모를 남겨 보세요"
        rows={3}
        className="w-full resize-none rounded-lg border border-gray-200 px-2.5 py-2 text-[13px] outline-none focus:border-violet-400"
      />
    </div>
  );
}

/**
 * The citation marker under the pointer ("[3]", "[2, 5–7]", "(Smith et al., 2020)"), looking at the
 * clicked text-layer span and its neighbours because pdf.js often splits a marker across spans.
 */
function citationAt(
  x: number,
  y: number,
): { snippet: string; context: string } | null {
  const span = document
    .elementsFromPoint(x, y)
    .find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        el.parentElement?.classList.contains("textLayer") === true,
    );
  if (!span) return null;
  const sibs = Array.from(span.parentElement!.children) as HTMLElement[];
  const i = sibs.indexOf(span);
  // Line breaks are <br>s in the text layer; author–year groups often start a line or two earlier.
  const textOf = (s: HTMLElement) =>
    s.tagName === "BR" ? " " : (s.textContent ?? "");
  const before = sibs
    .slice(Math.max(0, i - 8), i)
    .map(textOf)
    .join("");
  const cur = span.textContent ?? "";
  const after = sibs
    .slice(i + 1, i + 9)
    .map(textOf)
    .join("");
  const text = before + cur + after;
  const from = before.length;
  const to = from + cur.length;
  const groups = [
    ...text.matchAll(
      /\[[\d,\s–\-]+\]|\([^()]{0,300}?\b(?:19|20)\d{2}[a-z]?[^()]{0,300}?\)/g,
    ),
  ];
  // Character under the pointer, so only a click on the marker itself counts (pdf.js puts a whole line in one span).
  const offset = caretOffset(x, y, span);
  const at = offset == null ? null : from + offset;
  const hit =
    at == null
      ? null
      : (groups.find((g) => g.index! <= at && at <= g.index! + g[0].length) ??
        null);
  if (!hit || hit.index! + hit[0].length <= from || hit.index! >= to + 1)
    return null;
  const ctx = sibs
    .slice(Math.max(0, i - 8), i + 8)
    .map(textOf)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return { snippet: hit[0], context: ctx.slice(0, 600) };
}

/** "Figure 3" / "Table 2" / "Section 4.1" / "Eq. (5)" under the pointer. */
function mentionAt(x: number, y: number) {
  const span = document
    .elementsFromPoint(x, y)
    .find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        el.parentElement?.classList.contains("textLayer") === true,
    );
  if (!span) return null;
  const offset = caretOffset(x, y, span);
  if (offset == null) return null;
  const sibs = Array.from(span.parentElement!.children) as HTMLElement[];
  const i = sibs.indexOf(span);
  const before = sibs
    .slice(Math.max(0, i - 2), i)
    .map((s) => s.textContent ?? "")
    .join("");
  const after = sibs
    .slice(i + 1, i + 3)
    .map((s) => s.textContent ?? "")
    .join("");
  return mentionIn(
    before + (span.textContent ?? "") + after,
    before.length + offset,
  );
}

function caretOffset(x: number, y: number, span: HTMLElement): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    node = pos.offsetNode;
    offset = pos.offset;
  } else {
    const r = doc.caretRangeFromPoint?.(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  }
  if (!node || !span.contains(node)) return null;
  return offset;
}

function caretPosition(
  x: number,
  y: number,
): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) return { node: pos.offsetNode, offset: pos.offset };
  const r = doc.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

/** Global reader shortcuts (ignored while typing in a field). `onKey` returns true when handled. */
function ShortcutKeys({ onKey }: { onKey: (e: KeyboardEvent) => boolean }) {
  const ref = useRef(onKey);
  useEffect(() => {
    ref.current = onKey;
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.closest("input, textarea, select, [contenteditable=true]") ||
          e.isComposing)
      )
        return;
      if (ref.current(e)) e.preventDefault();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  return null;
}

function ZoomMenu({
  scale,
  onPick,
  onFitWidth,
  onFitPage,
}: {
  scale: number;
  onPick: (z: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-12 rounded py-0.5 text-center tabular-nums hover:bg-gray-100"
        title="확대 비율"
      >
        {Math.round(scale * 100)}%
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-1/2 z-50 mt-2 w-40 -translate-x-1/2 rounded-xl border border-gray-200 bg-white p-1 text-xs shadow-lg">
            {[
              ["너비에 맞춤", onFitWidth],
              ["페이지에 맞춤", onFitPage],
            ].map(([label, fn]) => (
              <button
                key={label as string}
                type="button"
                onClick={() => {
                  (fn as () => void)();
                  setOpen(false);
                }}
                className="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-gray-100"
              >
                {label as string}
              </button>
            ))}
            <div className="my-1 h-px bg-gray-100" />
            {ZOOM_PRESETS.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => {
                  onPick(z);
                  setOpen(false);
                }}
                className={cn(
                  "block w-full rounded-lg px-3 py-1.5 text-left tabular-nums hover:bg-gray-100",
                  Math.abs(z - scale) < 0.005 &&
                    "font-semibold text-violet-700",
                )}
              >
                {Math.round(z * 100)}%
              </button>
            ))}
            <p className="px-3 pt-1 pb-1.5 text-[10px] leading-4 text-gray-400">
              두 손가락 핀치 · Ctrl/⌘ + 휠 · Ctrl/⌘ +/−/0
            </p>
          </div>
        </>
      )}
    </div>
  );
}
