"use client";

import { memo, useMemo } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Highlight } from "@/lib/reader/types";
import { parseAligned } from "./alignment";
import type { DrawActions } from "./drawActions";
import { DrawingLayer, type DrawTool, type Stroke } from "./Drawing";
import { PageSideTab, TranslationPane } from "./PageTranslation";
import { PdfPage, type PageSize, type Rect } from "./PdfPage";
import { segMarks } from "./segMarks";
import type { AutoHighlightSet, TranslateLayout } from "./settings";
import { TranslatedPage } from "./TranslatedPage";
import type { AutoPick, AutoRects } from "./useAutoHighlights";
import type { SharedList } from "./useSharedList";

/** Settings that show on every page; one object, replaced only when one of them changes. */
export interface PageLook {
  autoSet: AutoHighlightSet;
  autoLabels: boolean;
  autoShow: boolean;
  autoKinds: AutoRects["k"][];
  autoTranslate: boolean;
  /** Font size of the sentence-linked translation, and the zoom it belongs to. */
  paneFont: number;
  paneScale: number;
}

/** What a page asks the reader to do. Always the same functions, so that they never make a page redraw. */
export interface PageActions {
  capture: (n: number, dataUrl: string, rect: Rect) => void;
  translateMode: (on: boolean, n?: number) => void;
  translate: (n: number) => void;
  translateAll: (n: number) => void;
  stopAll: () => void;
  /** Pointing at (`pin`: clicking) a translated sentence. */
  sentence: (n: number, idx: number | null, pin: boolean) => void;
  paneFont: (size: number) => void;
  autoTranslate: (on: boolean) => void;
}

interface Props {
  pdf: PDFDocumentProxy | null;
  n: number;
  total: number;
  size: PageSize;
  scale: number;
  visible: boolean;
  capturing: boolean;
  highlights: Highlight[];
  activeHighlight: string | null;
  /** The sentence linked to its translation, when it is on this page. */
  sync: { idx: number; rects: Highlight["rects"] } | null;
  flashRects?: Highlight["rects"];
  searchRects?: { rects: Highlight["rects"]; active: boolean }[];
  autoRects?: AutoRects[];
  picks?: AutoPick[];
  look: PageLook;
  /** null: not translating. */
  layout: TranslateLayout | null;
  translation?: string;
  translating: boolean;
  translationError?: string;
  batch: React.ComponentProps<typeof PageSideTab>["batch"];
  textReady: boolean;
  tool: DrawTool | null;
  strokes: SharedList<Stroke>;
  drawing: DrawActions;
  registerEl: (n: number, el: HTMLDivElement | null) => void;
  act: PageActions;
}

/** A page with its translation. Redrawn only when something about this page changes: a paper has dozens of them. */
export const PageRow = memo(function PageRow({ pdf, n, total, size, scale, visible, look, layout, act, translation, ...p }: Props) {
  const width = Math.floor(size.width * scale);
  const height = Math.floor(size.height * scale);
  const shownAuto = useMemo(() => (look.autoShow ? p.autoRects?.filter((x) => look.autoKinds.includes(x.k)) : undefined), [look.autoShow, look.autoKinds, p.autoRects]);
  /** Highlights (yours and AI) shown on the translated sentences. */
  const marks = useMemo(
    () => (layout ? segMarks(parseAligned(translation), p.highlights, p.picks, look.autoSet, look.autoShow) : undefined),
    [layout, translation, p.highlights, p.picks, look.autoSet, look.autoShow],
  );
  const sideTab = !layout && p.textReady;
  const aside = useMemo(
    () =>
      sideTab ? (
        <PageSideTab
          batch={p.batch}
          onTranslatePage={() => act.translateMode(true, n)}
          onTranslateAll={() => {
            act.translateMode(true);
            act.translateAll(n);
          }}
        />
      ) : null,
    [sideTab, p.batch, act, n],
  );
  const translated = {
    pdf,
    pageNumber: n,
    width,
    height,
    scale,
    visible,
    translation,
    busy: p.translating,
    error: p.translationError,
    onTranslate: () => act.translate(n),
    marks,
  };
  const inPlace = layout === "only" && pdf ? <TranslatedPage {...translated} pdf={pdf} className="absolute inset-0 z-[3] overflow-hidden bg-white" /> : null;
  const overlay = (
    <>
      {inPlace}
      <DrawingLayer page={n} width={size.width} height={size.height} strokes={p.strokes} tool={p.tool} actions={p.drawing} />
    </>
  );
  if (!pdf) return null;
  return (
    <div className="flex items-start gap-4">
      <PdfPage
        pdf={pdf}
        pageNumber={n}
        size={size}
        scale={scale}
        visible={visible}
        captureMode={p.capturing}
        highlights={p.highlights}
        activeHighlight={p.activeHighlight}
        syncRects={layout ? p.sync?.rects : undefined}
        flashRects={p.flashRects}
        searchRects={p.searchRects}
        autoSet={look.autoSet}
        autoLabels={look.autoLabels}
        autoRects={shownAuto}
        overlay={overlay}
        onCapture={act.capture}
        registerEl={p.registerEl}
        aside={aside}
      />
      {layout === "dual" && <TranslatedPage {...translated} pdf={pdf} activeSeg={p.sync?.idx ?? null} onSeg={(idx, pin) => act.sentence(n, idx, pin)} />}
      {layout === "side" && (
        <TranslationPane
          page={n}
          numPages={total}
          width={width}
          height={height}
          zoom={scale / look.paneScale}
          text={translation}
          busy={p.translating}
          error={p.translationError}
          batch={p.batch}
          fontSize={look.paneFont}
          onTranslate={() => act.translate(n)}
          onTranslateAll={() => act.translateAll(n)}
          onStopAll={act.stopAll}
          onFontSize={act.paneFont}
          onClose={() => act.translateMode(false)}
          autoTranslate={look.autoTranslate}
          onAutoTranslate={act.autoTranslate}
          activeSeg={p.sync?.idx ?? null}
          marks={marks}
          onSegHover={(idx) => act.sentence(n, idx, false)}
          onSegClick={(idx) => act.sentence(n, idx, true)}
        />
      )}
    </div>
  );
});
