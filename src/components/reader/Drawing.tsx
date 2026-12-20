"use client";

import { Eraser, Highlighter, PenLine, Redo2, Trash2, Underline, Undo2, X } from "lucide-react";
import { memo, useEffect, useRef, useSyncExternalStore } from "react";
import type { HighlightColor } from "@/lib/reader/types";
import { cn } from "@/lib/utils";
import { HIGHLIGHT_COLORS, rectsFromRange } from "./highlights";
import type { DrawActions } from "./drawActions";
import { inkPath, widthAt } from "./ink";
import { LiveInk } from "./liveInk";
import { boxesOf, isStraight, rangeOf, readPageText, type TextAlong, textAlong, underlinedText } from "./textUnderLine";
import { type SharedList, useOnPage } from "./useSharedList";

/** One freehand stroke. Points are page fractions; width is in PDF points (scale-independent). */
export interface Stroke {
  id: string;
  page: number;
  tool: "pen" | "marker";
  color: string;
  width: number;
  points: [number, number][];
  /** How hard a real pen was pressed at each point (0–1); the line gets thicker with it. */
  p?: number[];
}

export interface DrawTool {
  tool: "pen" | "marker" | "underline" | "eraser";
  color: string;
  width: number;
}

export const PEN_COLORS = ["#111827", "#dc2626", "#2563eb", "#16a34a", "#9333ea", "#f59e0b"];
const PEN_WIDTHS = [1.2, 2.4, 4];
const MARKER_WIDTH = 12;
const UNDERLINE_WIDTH = 1.5;
/** The marker and the underline tool mark text: what they make are highlights, in the highlight colours. */
const MARK_COLORS = (Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((c) => HIGHLIGHT_COLORS[c].dot);
export const markColor = (dot: string) => (Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).find((c) => HIGHLIGHT_COLORS[c].dot === dot) ?? "yellow";
/** The highlight colour an underline drawn with this pen is listed under. */
const PEN_AS: Record<string, HighlightColor> = { "#dc2626": "pink", "#16a34a": "green", "#9333ea": "purple", "#f59e0b": "yellow" };
export const penMarkColor = (pen: string): HighlightColor => PEN_AS[pen] ?? "blue";
export type MarkStyle = "marker" | "underline";
export const DEFAULT_TOOL: DrawTool = { tool: "pen", color: PEN_COLORS[1], width: PEN_WIDTHS[1] };

/** Smooth SVG path through the points (quadratic curves through the midpoints). */
function pathOf(points: [number, number][], w: number, h: number): string {
  if (points.length === 0) return "";
  const p = points.map(([x, y]) => [x * w, y * h] as const);
  if (p.length === 1) return `M${p[0][0]} ${p[0][1]} l0.01 0`;
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i][0] + p[i + 1][0]) / 2;
    const my = (p[i][1] + p[i + 1][1]) / 2;
    d += ` Q${p[i][0]} ${p[i][1]} ${mx} ${my}`;
  }
  const last = p[p.length - 1];
  return `${d} L${last[0]} ${last[1]}`;
}

/** Whether an Apple Pencil or other pen has been used here; from then on fingers scroll and only the pen draws. */
const PEN_KEY = "eclipse.pen";
let penSeen = false;
try {
  penSeen = localStorage.getItem(PEN_KEY) === "1";
} catch {
  /* on the server, or storage blocked */
}
let penDown = false;
let penUpAt = -Infinity;
/** The pen is writing, or just lifted: a touch now is the resting hand. */
export const penActive = () => penDown || performance.now() - penUpAt < 350;
const isStylus = (t: Touch) => (t as Touch & { touchType?: string }).touchType === "stylus"; // Safari only

/** The canvas lines are drawn on while the pen is down; there while a tool is in use. */
let ink: LiveInk | null = null;
export function InkCanvas() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    ink = new LiveInk(ref.current!);
    return () => void (ink = null);
  }, []);
  return <canvas ref={ref} data-ink className="pointer-events-none absolute inset-0 z-[16] size-full" />;
}

const SavedStroke = memo(function SavedStroke({ s, w, h }: { s: Stroke; w: number; h: number }) {
  if (s.p?.length === s.points.length) return <path d={inkPath(s.points.map(([x, y]) => [x * w, y * h] as const), s.p, s.width)} fill={s.color} />;
  const marker = s.tool === "marker";
  return (
    <path
      d={pathOf(s.points, w, h)}
      fill="none"
      stroke={s.color}
      strokeWidth={s.width}
      strokeLinecap={marker ? "butt" : "round"}
      strokeLinejoin="round"
      opacity={marker ? 0.45 : 1}
      style={marker ? { mixBlendMode: "multiply" } : undefined}
    />
  );
});

interface Live {
  stroke: Stroke;
  /** The same points on the screen. */
  points: { x: number; y: number }[];
  /** Where the page is; it doesn't move while the pen is down. */
  page: DOMRect;
  /** Pixels per PDF point. */
  unit: number;
  found: TextAlong | null;
}

/** Strokes on one page; captures pointer input while a drawing tool is active. */
export const DrawingLayer = memo(function DrawingLayer({
  page,
  width,
  height,
  strokes: list,
  tool,
  actions,
}: {
  page: number;
  width: number; // page size in PDF points
  height: number;
  strokes: SharedList<Stroke>;
  tool: DrawTool | null;
  actions: DrawActions;
}) {
  const strokes = useOnPage(list, page);
  const ref = useRef<SVGSVGElement | null>(null);
  const live = useRef<Live | null>(null);
  const pointerRef = useRef<number | null>(null);
  const kind = tool?.tool ?? null;
  const onText = kind === "marker" || kind === "underline";

  const pageEl = () => ref.current?.closest<HTMLDivElement>(".reader-page") ?? null;

  // The pen must not scroll the page, the hand resting beside it neither; fingers still do. Only the start of a
  // touch is looked at: a listener for movements would make every scroll wait for this page's scripts.
  useEffect(() => {
    const el = ref.current;
    if (!el || !kind) return;
    const hold = (e: TouchEvent) => {
      if (e.cancelable && (penActive() || Array.from(e.changedTouches).some(isStylus))) e.preventDefault();
    };
    el.addEventListener("touchstart", hold, { passive: false });
    return () => el.removeEventListener("touchstart", hold);
  }, [kind]);

  // Measure the words of the page in view before the pen comes down.
  useEffect(() => {
    if (!onText) return;
    const t = setTimeout(() => {
      const el = pageEl();
      const r = el?.getBoundingClientRect();
      if (el && r && r.bottom > 0 && r.top < window.innerHeight) readPageText(el);
    }, 50);
    return () => clearTimeout(t);
  }, [onText]);

  if (strokes.length === 0 && !tool) return null;

  const fraction = (p: { x: number; y: number }, r: DOMRect): [number, number] => [round((p.x - r.left) / r.width, 1e5), round((p.y - r.top) / r.height, 1e5)];
  const onPage = (p: { x: number; y: number }, r: DOMRect) => ({ x: p.x - r.left, y: p.y - r.top });

  const eraseAt = ([x, y]: [number, number]) => {
    const radius = 10; // PDF points
    const hit = actions
      .strokesOn(page)
      .filter((s) => s.points.some(([px, py]) => Math.hypot((px - x) * width, (py - y) * height) < radius + s.width / 2))
      .map((s) => s.id);
    const marks = actions
      .erasable(page)
      .filter((h) => h.rects.some((r) => x >= r.x && x <= r.x + r.w && (h.style === "underline" ? Math.abs(y - (r.y + r.h)) * height < radius / 2 : y >= r.y && y <= r.y + r.h)))
      .map((h) => h.id);
    if (hit.length || marks.length) actions.erase(hit, marks);
  };

  const boxes = (found: TextAlong) => {
    const el = pageEl();
    return el ? rectsFromRange(rangeOf(found), new Map([[page, el]])).filter((p) => p.rects.length) : [];
  };

  /** Shows the line as far as the pen has come, `added` points more than before. */
  const paint = (l: Live, added: number) => {
    if (!ink) return;
    const { stroke: s, points, page: r, unit } = l;
    if (!onText) {
      for (let n = points.length - added + 1; n <= points.length; n++) ink.extend(points.slice(Math.max(0, n - 3), n), s.color, s.width * unit * (s.p ? widthAt((s.p[n - 1] + (s.p[n - 2] ?? s.p[n - 1])) / 2) : 1));
      return;
    }
    const el = pageEl();
    const [a, b] = [points[0], points[points.length - 1]];
    const text = el && Math.hypot(a.x - b.x, a.y - b.y) >= 6 ? readPageText(el) : null; // less is a tap
    l.found = text && textAlong(text, onPage(a, r), onPage(b, r), kind === "underline");
    if (text && l.found) {
      const line = UNDERLINE_WIDTH * unit;
      const words = boxesOf(text, l.found).map((q) => (kind === "underline" ? { x: q.left + r.left, y: q.top + q.height * 0.95 + r.top, w: q.width, h: line } : { x: q.left + r.left, y: q.top + r.top, w: q.width, h: q.height }));
      ink.boxes(words, s.color, kind === "underline" ? 1 : 0.45);
    } else if (text) ink.line(kind === "underline" ? [a, b] : points, s.color, s.width * unit, kind === "underline" ? 1 : 0.45);
    else ink.wipe();
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    if (pointerRef.current !== e.pointerId) return;
    pointerRef.current = null;
    if (e.pointerType === "pen") {
      penDown = false;
      penUpAt = performance.now();
    }
    const l = live.current;
    live.current = null;
    ink?.wipeSoon();
    // The system can cut a pen line short (a notification, a palm): keep what was written.
    if (!l || !tool || (cancelled && (e.pointerType !== "pen" || l.points.length < 4))) return;
    const { stroke, points, page: r, unit } = l;
    const [a, b] = [points[0], points[points.length - 1]];
    if (onText) {
      const found = l.found ? boxes(l.found) : [];
      if (found.length) return actions.markText(tool.tool as MarkStyle, stroke.color, found);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 6 && points.length < 8) return; // a tap
      // No text here (a figure, the margin): the line itself, straight for the underline tool.
      if (tool.tool === "underline") stroke.points = [stroke.points[0], stroke.points[stroke.points.length - 1]];
    }
    const el = tool.tool === "pen" && isStraight(points, unit) ? pageEl() : null;
    const under = el && underlinedText(readPageText(el), onPage(a, r), onPage(b, r));
    const words = under ? boxes(under) : [];
    actions.addStroke(simplify(stroke, 0.0008), words.length ? words : null);
  };

  return (
    <svg
      ref={ref}
      data-drawing={page}
      viewBox={`0 0 ${width} ${height}`}
      className={cn(
        "absolute inset-0 size-full",
        tool ? "z-[15] select-none [-webkit-touch-callout:none]" : "pointer-events-none z-[1]",
        tool && (penSeen ? "touch-pan-y" : "touch-none"),
      )}
      style={{ cursor: tool ? (tool.tool === "eraser" ? "cell" : "crosshair") : undefined }}
      onPointerDown={(e) => {
        if (!tool || (e.pointerType === "mouse" && e.button !== 0)) return;
        if (e.pointerType === "pen") {
          penDown = true;
          if (!penSeen) {
            penSeen = true;
            // From now on fingers scroll here (the class above, without redrawing the page under the pen).
            ref.current!.classList.replace("touch-none", "touch-pan-y");
            try {
              localStorage.setItem(PEN_KEY, "1");
            } catch {
              /* asked again next time */
            }
          }
        }
        // With a pen around, fingers scroll and the palm is ignored.
        if (e.pointerType === "touch" && penSeen) return;
        if (pointerRef.current !== null) return;
        e.preventDefault();
        e.stopPropagation();
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        pointerRef.current = e.pointerId;
        const r = ref.current!.getBoundingClientRect();
        const at = { x: e.clientX, y: e.clientY };
        if (tool.tool === "eraser") return eraseAt(fraction(at, r));
        const stroke: Stroke = { id: crypto.randomUUID(), page, tool: tool.tool === "marker" ? "marker" : "pen", color: tool.color, width: tool.tool === "underline" ? UNDERLINE_WIDTH : tool.width, points: [fraction(at, r)] };
        if (tool.tool === "pen" && e.pointerType === "pen") stroke.p = [round(e.pressure, 100)];
        live.current = { stroke, points: [at], page: r, unit: r.width / width, found: null };
        ink?.begin();
        paint(live.current, 1);
      }}
      onPointerMove={(e) => {
        if (!tool || pointerRef.current !== e.pointerId) return;
        // Every position the pen went through since the last frame, not only the latest.
        const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
        const events = all.length ? all : [e.nativeEvent];
        const l = live.current;
        if (!l) {
          const r = ref.current!.getBoundingClientRect();
          for (const ev of events) eraseAt(fraction({ x: ev.clientX, y: ev.clientY }, r));
          return;
        }
        for (const ev of events) {
          const at = { x: ev.clientX, y: ev.clientY };
          l.points.push(at);
          l.stroke.points.push(fraction(at, l.page));
          l.stroke.p?.push(round(ev.pressure, 100));
        }
        paint(l, events.length);
      }}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onMouseUp={(e) => tool && e.stopPropagation()}
    >
      {strokes.map((s) => (
        <SavedStroke key={s.id} s={s} w={width} h={height} />
      ))}
    </svg>
  );
});

const round = (n: number, steps: number) => Math.round(n * steps) / steps;

/** Drops points closer than `eps` to the previous kept point (keeps files small). */
function simplify(s: Stroke, eps: number): Stroke {
  const last = s.points.length - 1;
  if (last < 2) return s;
  const keep = [0];
  for (let i = 1; i < last; i++) {
    const [x, y] = s.points[keep[keep.length - 1]];
    if (Math.hypot(s.points[i][0] - x, s.points[i][1] - y) > eps) keep.push(i);
  }
  keep.push(last);
  return { ...s, points: keep.map((i) => s.points[i]), ...(s.p ? { p: keep.map((i) => s.p![i]) } : {}) };
}

/** Floating palette shown while drawing. */
export function DrawPalette({
  tool,
  onTool,
  actions,
  page,
  onClose,
}: {
  tool: DrawTool;
  onTool: (t: DrawTool) => void;
  actions: DrawActions;
  /** The page on screen. */
  page: number;
  onClose: () => void;
}) {
  const possible = useSyncExternalStore(actions.subscribe, actions.possible, () => 0);
  const onText = tool.tool === "marker" || tool.tool === "underline";
  const colors = onText ? MARK_COLORS : PEN_COLORS;
  const widths = onText ? [] : PEN_WIDTHS;
  // Changing between the two keeps the colour.
  const mark = onText && MARK_COLORS.includes(tool.color) ? tool.color : null;
  const btn = (active: boolean) =>
    cn("flex size-8 shrink-0 items-center justify-center rounded-lg pointer-coarse:size-10", active ? "bg-violet-100 text-violet-700" : "text-gray-600 hover:bg-gray-100");
  return (
    <div
      data-draw-palette
      className="fixed bottom-6 left-1/2 z-50 flex w-max max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-2xl border border-gray-200 bg-white px-2 py-1.5 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.35)]"
    >
      <button type="button" title="형광펜 (글자에 맞춰 칠해져요)" aria-label="형광펜" className={btn(tool.tool === "marker")} onClick={() => onTool({ tool: "marker", color: mark ?? HIGHLIGHT_COLORS.yellow.dot, width: MARKER_WIDTH })}>
        <Highlighter className="size-4" />
      </button>
      <button type="button" title="밑줄 (글자에 맞춰 그어져요)" aria-label="밑줄" className={btn(tool.tool === "underline")} onClick={() => onTool({ tool: "underline", color: mark ?? HIGHLIGHT_COLORS.blue.dot, width: UNDERLINE_WIDTH })}>
        <Underline className="size-4" />
      </button>
      <button type="button" title="펜" aria-label="펜" className={btn(tool.tool === "pen")} onClick={() => onTool({ tool: "pen", color: PEN_COLORS[1], width: PEN_WIDTHS[1] })}>
        <PenLine className="size-4" />
      </button>
      <button type="button" title="지우개" aria-label="지우개" className={btn(tool.tool === "eraser")} onClick={() => onTool({ ...tool, tool: "eraser" })}>
        <Eraser className="size-4" />
      </button>
      {tool.tool !== "eraser" && (
        <>
          <div className="mx-1 h-5 w-px bg-gray-200" />
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`색 ${c}`}
              onClick={() => onTool({ ...tool, color: c })}
              className={cn("size-6 shrink-0 rounded-full ring-offset-2 pointer-coarse:mx-0.5 pointer-coarse:size-7", tool.color === c && "ring-2 ring-violet-500")}
              style={{ background: c }}
            />
          ))}
          {widths.length > 0 && <div className="mx-1 h-5 w-px bg-gray-200" />}
          {widths.map((w) => (
            <button key={w} type="button" aria-label={`굵기 ${w}`} onClick={() => onTool({ ...tool, width: w })} className={btn(tool.width === w)}>
              <span className="rounded-full bg-current" style={{ width: Math.min(18, w * 2 + 2), height: Math.min(14, w + 1) }} />
            </button>
          ))}
        </>
      )}
      <div className="mx-1 h-5 w-px bg-gray-200" />
      <button type="button" title="실행 취소 (Ctrl+Z)" aria-label="실행 취소" disabled={!(possible & 1)} className={cn(btn(false), "disabled:opacity-30")} onClick={actions.undo}>
        <Undo2 className="size-4" />
      </button>
      <button type="button" title="다시 실행" aria-label="다시 실행" disabled={!(possible & 2)} className={cn(btn(false), "disabled:opacity-30")} onClick={actions.redo}>
        <Redo2 className="size-4" />
      </button>
      <button type="button" title="이 페이지 필기 모두 지우기" aria-label="이 페이지 필기 지우기" className={btn(false)} onClick={() => actions.clearPage(page)}>
        <Trash2 className="size-4" />
      </button>
      <button type="button" onClick={onClose} className="ml-1 flex shrink-0 items-center gap-1 rounded-lg bg-gray-900 px-2.5 py-1.5 text-xs font-semibold text-white">
        <X className="size-3.5" /> 완료
      </button>
    </div>
  );
}
