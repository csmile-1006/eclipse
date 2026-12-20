import "server-only";
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { Stroke } from "@/components/reader/Drawing";
import type { Highlight, HighlightColor } from "./types";

export interface ZoteroAnnotation {
  key: string;
  /** Zotero's codes: 1 highlight, 2 sticky note, 3 image area, 4 ink, 5 underline, 6 text. */
  type: number;
  text: string;
  comment: string;
  color: string;
  addedAt: string;
  /** JSON: where it is, in PDF points. */
  position: string;
}

interface Position {
  pageIndex: number;
  rects?: number[][];
  nextPageRects?: number[][];
  width?: number;
  paths?: number[][];
}

/** Zotero's palette → the five highlight colours here. */
const COLORS: Record<string, HighlightColor> = {
  "#ffd400": "yellow",
  "#f19837": "yellow",
  "#5fb236": "green",
  "#2ea8e5": "blue",
  "#ff6666": "pink",
  "#e56eee": "pink",
  "#a28ae5": "purple",
};

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1e5) / 1e5;

/** PDF points → fractions of the page as it is shown (cropped and rotated), from its top left corner. */
function pageMapper(doc: PDFDocument, index: number): (x: number, y: number) => [number, number] {
  const page = doc.getPage(index);
  const box = (b: { x: number; y: number; width: number; height: number }) => [b.x, b.y, b.x + b.width, b.y + b.height];
  const media = box(page.getMediaBox());
  const crop = box(page.getCropBox());
  let [x0, y0, x1, y1] = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
  if (x1 <= x0 || y1 <= y0) [x0, y0, x1, y1] = media;
  const turn = ((page.getRotation().angle % 360) + 360) % 360;
  return (x, y) => {
    const u = (x - x0) / (x1 - x0);
    const v = (y1 - y) / (y1 - y0);
    const [a, b] = turn === 90 ? [1 - v, u] : turn === 180 ? [1 - u, 1 - v] : turn === 270 ? [v, 1 - u] : [u, v];
    return [round(a), round(b)];
  };
}

/** Zotero annotations as highlights and pen strokes on the same PDF. */
export async function convertAnnotations(pdf: Buffer, list: ZoteroAnnotation[]): Promise<{ highlights: Highlight[]; strokes: Stroke[] }> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPageCount();
  const highlights: Highlight[] = [];
  const strokes: Stroke[] = [];
  for (const a of list) {
    const pos = JSON.parse(a.position) as Position;
    if (!(pos.pageIndex >= 0 && pos.pageIndex < pages)) continue;
    if (pos.paths) {
      const at = pageMapper(doc, pos.pageIndex);
      for (const path of pos.paths) {
        const points: [number, number][] = [];
        for (let i = 0; i + 1 < path.length; i += 2) points.push(at(path[i], path[i + 1]));
        if (points.length) strokes.push({ id: randomUUID(), page: pos.pageIndex + 1, tool: "pen", color: a.color, width: pos.width ?? 2, points });
      }
      continue;
    }
    // A highlight that runs over to the next page becomes one on each page.
    for (const [index, rects] of [
      [pos.pageIndex, pos.rects],
      [pos.pageIndex + 1, pos.nextPageRects],
    ] as const) {
      if (!rects?.length || index >= pages) continue;
      const at = pageMapper(doc, index);
      highlights.push({
        id: randomUUID(),
        page: index + 1,
        color: COLORS[a.color.toLowerCase()] ?? "yellow",
        text: a.text,
        rects: rects.map(([l, b, r, t]) => {
          const [ax, ay] = at(l, t);
          const [bx, by] = at(r, b);
          return { x: Math.min(ax, bx), y: Math.min(ay, by), w: round(Math.abs(bx - ax)), h: round(Math.abs(by - ay)) };
        }),
        note: a.comment,
        createdAt: a.addedAt,
      });
    }
  }
  return { highlights, strokes };
}
