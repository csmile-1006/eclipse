"use client";

import { memo, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { Highlight } from "@/lib/reader/types";
import { cn } from "@/lib/utils";
import { HIGHLIGHT_COLORS } from "./highlights";
import { AUTO_STYLE, autoLineStyle, type AutoRects } from "./useAutoHighlights";
import type { AutoHighlightSet } from "./settings";
import { canvasScale } from "./browserCompat";
import { loadPdfjs } from "./pdfjs";
import { untilCalm } from "./scrollCalm";
import { attachSelection } from "./textLayerSelection";
import "./pdf-text-layer.css";

export interface PageSize {
  width: number; // PDF points at scale 1
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  size: PageSize;
  scale: number;
  visible: boolean;
  captureMode: boolean;
  highlights: Highlight[];
  activeHighlight: string | null;
  /** Source sentence linked to the translation the user is pointing at. */
  syncRects?: Highlight["rects"];
  /** A cited sentence the reader asked to see (fades out). */
  flashRects?: Highlight["rects"];
  /** Search matches on this page; `active` marks the current result. */
  searchRects?: { rects: Highlight["rects"]; active: boolean }[];
  /** AI auto highlights (key sentences) located on this page. */
  autoRects?: AutoRects[];
  autoSet?: AutoHighlightSet;
  autoLabels?: boolean;
  /** Layer drawn above the text (freehand drawing). */
  overlay?: React.ReactNode;
  onCapture: (pageNumber: number, dataUrl: string, rectCss: Rect) => void;
  /** Extra UI attached to the page (e.g. the floating translate tab on its right edge). */
  aside?: React.ReactNode;
  registerEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

/** One PDF page: canvas + selectable text layer, rendered when it is near the viewport. */
export const PdfPage = memo(function PdfPage({
  pdf,
  pageNumber,
  size,
  scale,
  visible,
  captureMode,
  highlights,
  activeHighlight,
  syncRects,
  flashRects,
  searchRects,
  autoRects,
  autoSet = "spread",
  autoLabels = false,
  overlay,
  onCapture,
  registerEl,
  aside,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const detachSelection = useRef<(() => void) | null>(null);
  useEffect(() => () => detachSelection.current?.(), []);
  const [rendered, setRendered] = useState<number | null>(null);
  const [drag, setDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);

  const cssW = Math.floor(size.width * scale);
  const cssH = Math.floor(size.height * scale);

  useEffect(() => {
    if (!visible || rendered === scale) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const dpr = canvasScale(viewport.width, viewport.height);
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      task = page.render({
        canvas,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      try {
        await task.promise;
      } catch {
        return; // cancelled
      }
      if (!cancelled) setRendered(scale);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, scale, visible, rendered]);

  // The selectable text, once the page is drawn. Laying it out keeps the browser busy, so not in mid-scroll.
  useEffect(() => {
    if (rendered !== scale) return;
    let cancelled = false;
    (async () => {
      const page = await pdf.getPage(pageNumber);
      await untilCalm();
      const { TextLayer } = await loadPdfjs();
      if (cancelled || !textRef.current) return;
      detachSelection.current?.();
      detachSelection.current = null;
      textRef.current.replaceChildren();
      // Lay the invisible text out in the PDF's own embedded fonts (loaded by the canvas render
      // above) instead of a generic serif/sans substitute, so every character sits on its glyph —
      // otherwise selection and highlights drift by a few letters along a line.
      const textContent = await page.getTextContent();
      if (cancelled || !textRef.current) return;
      for (const [name, style] of Object.entries(textContent.styles)) {
        const fallback = style.fontFamily || "sans-serif";
        try {
          if (document.fonts.check(`12px "${name}"`)) style.fontFamily = `"${name}", ${fallback}`;
        } catch {
          /* unusual font name: keep the substitute */
        }
      }
      const layer = new TextLayer({
        textContentSource: textContent,
        container: textRef.current,
        viewport: page.getViewport({ scale }),
      });
      await layer.render().catch(() => undefined);
      if (cancelled || !textRef.current) return;
      detachSelection.current = attachSelection(textRef.current);
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, pageNumber, scale, rendered]);

  // Far from the screen (only ever said on Safari): give the page's memory back. An iPad shows blank pages once
  // all canvases together pass its limit.
  useEffect(() => {
    if (visible || rendered === null) return;
    const canvas = canvasRef.current;
    if (canvas) canvas.width = canvas.height = 0;
    setRendered(null);
  }, [visible, rendered]);

  const point = (e: React.PointerEvent) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
      y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
    };
  };

  const finishCapture = () => {
    if (!drag || !canvasRef.current) return setDrag(null);
    const rect = {
      x: Math.min(drag.x0, drag.x1),
      y: Math.min(drag.y0, drag.y1),
      w: Math.abs(drag.x1 - drag.x0),
      h: Math.abs(drag.y1 - drag.y0),
    };
    setDrag(null);
    if (rect.w < 12 || rect.h < 12) return;
    const src = canvasRef.current;
    const k = src.width / cssW;
    const out = document.createElement("canvas");
    const maxSide = 1600;
    const sw = rect.w * k;
    const sh = rect.h * k;
    const fit = Math.min(1, maxSide / Math.max(sw, sh));
    out.width = Math.round(sw * fit);
    out.height = Math.round(sh * fit);
    const ctx = out.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(
      src,
      rect.x * k,
      rect.y * k,
      sw,
      sh,
      0,
      0,
      out.width,
      out.height,
    );
    onCapture(pageNumber, out.toDataURL("image/png"), rect);
  };

  const sel = drag && {
    left: Math.min(drag.x0, drag.x1),
    top: Math.min(drag.y0, drag.y1),
    width: Math.abs(drag.x1 - drag.x0),
    height: Math.abs(drag.y1 - drag.y0),
  };

  return (
    <div
      ref={(el) => {
        wrapRef.current = el;
        registerEl(pageNumber, el);
      }}
      data-page={pageNumber}
      className="reader-page"
      style={
        {
          width: cssW,
          height: cssH,
          "--scale-factor": scale,
          "--total-scale-factor": scale,
          "--user-unit": 1,
          "--scale-round-x": "1px",
          "--scale-round-y": "1px",
        } as React.CSSProperties
      }
    >
      <canvas
        ref={canvasRef}
        className="page-canvas"
        aria-label={`Page ${pageNumber}`}
      />
      {/* Blending with the page costs time on every frame: only where there is something to blend. */}
      <div
        className={cn("pointer-events-none absolute inset-0", (highlights.length > 0 || !!autoRects?.length) && "mix-blend-multiply")}
        aria-hidden
      >
        {autoRects?.flatMap((a, ai) => {
          const st = autoLineStyle(a.k, autoSet);
          return a.rects.map((r, i) => (
            <div
              key={`auto-${ai}-${i}`}
              data-auto={a.k}
              className="absolute rounded-[1px]"
              style={{
                left: `${r.x * 100}%`,
                top: `${(r.y + r.h * st.top) * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * st.height * 100}%`,
                background: st.background,
              }}
            />
          ));
        })}
        {highlights.map((h) =>
          h.rects.map((r, i) => (
            <div
              key={`${h.id}-${i}`}
              data-underline={h.style === "underline" || undefined}
              className="absolute rounded-[2px]"
              style={{
                left: `${r.x * 100}%`,
                top: `${(h.style === "underline" ? r.y + r.h * 0.95 : r.y) * 100}%`,
                width: `${r.w * 100}%`,
                height: h.style === "underline" ? Math.max(1.5, 1.5 * scale) : `${r.h * 100}%`,
                background: h.style === "underline" ? (h.ink ?? HIGHLIGHT_COLORS[h.color].dot) : HIGHLIGHT_COLORS[h.color].fill,
                outline:
                  activeHighlight === h.id
                    ? `2px solid ${HIGHLIGHT_COLORS[h.color].dot}`
                    : undefined,
              }}
            />
          )),
        )}
      </div>
      {autoLabels &&
        autoRects?.map((a, ai) =>
          a.rects[0] ? (
            <span
              key={`auto-label-${ai}`}
              aria-hidden
              className="pointer-events-none absolute z-[1] -translate-y-full rounded-[3px] px-1 text-[9px] leading-[13px] font-semibold text-gray-800 shadow-sm"
              style={{
                left: `${a.rects[0].x * 100}%`,
                top: `${a.rects[0].y * 100}%`,
                background: AUTO_STYLE[a.k].fill,
              }}
            >
              {AUTO_STYLE[a.k].label}
            </span>
          ) : null,
        )}
      {searchRects?.flatMap((m, mi) =>
        m.rects.map((r, i) => (
          <div
            key={`find-${mi}-${i}`}
            aria-hidden
            data-search-active={m.active || undefined}
            className={
              m.active
                ? "pointer-events-none absolute rounded-[2px] bg-orange-400/45 ring-2 ring-orange-500"
                : "pointer-events-none absolute rounded-[2px] bg-yellow-300/50"
            }
            style={{
              left: `${r.x * 100}%`,
              top: `${r.y * 100}%`,
              width: `${r.w * 100}%`,
              height: `${r.h * 100}%`,
            }}
          />
        )),
      )}
      {flashRects?.map((r, i) => (
        <div
          key={`flash-${i}`}
          aria-hidden
          data-flash
          className="reader-flash pointer-events-none absolute rounded-[2px] bg-amber-300/50 ring-2 ring-amber-400"
          style={{
            left: `${r.x * 100}%`,
            top: `${r.y * 100}%`,
            width: `${r.w * 100}%`,
            height: `${r.h * 100}%`,
          }}
        />
      ))}
      {syncRects?.map((r, i) => (
        <div
          key={`sync-${i}`}
          aria-hidden
          className="pointer-events-none absolute rounded-[2px] bg-sky-300/35 ring-1 ring-sky-400/70"
          style={{
            left: `${r.x * 100}%`,
            top: `${r.y * 100}%`,
            width: `${r.w * 100}%`,
            height: `${r.h * 100}%`,
          }}
        />
      ))}
      {highlights.some((h) => h.note) &&
        highlights
          .filter((h) => h.note && h.rects[0])
          .map((h) => (
            <span
              key={`note-${h.id}`}
              title={h.note}
              className="pointer-events-none absolute z-[1] size-2.5 -translate-x-full rounded-full ring-2 ring-white"
              style={{
                left: `${h.rects[0].x * 100}%`,
                top: `${h.rects[0].y * 100}%`,
                background: HIGHLIGHT_COLORS[h.color].dot,
              }}
            />
          ))}
      <div ref={textRef} className="textLayer" />
      {overlay}
      {aside}
      {rendered !== scale && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">
          {pageNumber}
        </div>
      )}
      {captureMode && (
        <div
          className="absolute inset-0 z-10 cursor-crosshair"
          onPointerDown={(e) => {
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            const p = point(e);
            setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
          }}
          onPointerMove={(e) => {
            if (!drag) return;
            const p = point(e);
            setDrag({ ...drag, x1: p.x, y1: p.y });
          }}
          onPointerUp={finishCapture}
          onPointerCancel={() => setDrag(null)}
        >
          {sel && (
            <div
              className="absolute border-2 border-violet-500 bg-violet-500/10"
              style={{
                left: sel.left,
                top: sel.top,
                width: sel.width,
                height: sel.height,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
});
