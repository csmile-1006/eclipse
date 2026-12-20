"use client";

interface Point {
  x: number;
  y: number;
}
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}
/** A word boundary: its place in the text and on the page. */
interface Edge {
  i: number;
  x: number;
}
interface Piece {
  /** Place in reading order. */
  k: number;
  node: Text;
  box: Box;
  starts?: Edge[];
  ends?: Edge[];
}

/** The text of a page as it lies there, in pixels from the page's top left corner. */
export interface PageText {
  pieces: Piece[];
  /** Height of an ordinary line. */
  size: number;
}

const known = new WeakMap<Element, { first: ChildNode | null; width: number; text: PageText }>();

/** Measured once per page and zoom: asking the browser for positions on every pen movement is what makes a pen lag. */
export function readPageText(page: HTMLElement): PageText {
  const layer = page.querySelector(".textLayer");
  if (!layer) return { pieces: [], size: 0 };
  const origin = page.getBoundingClientRect();
  const had = known.get(layer);
  if (had && had.first === layer.firstChild && had.width === origin.width) return had.text;
  const pieces: Piece[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    if (!node.data.trim() || !node.parentElement) continue;
    const r = node.parentElement.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const box = { left: r.left - origin.left, top: r.top - origin.top, right: r.right - origin.left, bottom: r.bottom - origin.top, width: r.width, height: r.height };
    pieces.push({ k: pieces.length, node, box });
  }
  const heights = pieces.map((p) => p.box.height).sort((a, b) => a - b);
  const text = { pieces, size: heights[heights.length >> 1] ?? 0 };
  if (pieces.length) known.set(layer, { first: layer.firstChild, width: origin.width, text });
  return text;
}

/** The start or end of a word in `piece` that is nearest to x. */
function wordEdge(piece: Piece, x: number, side: "start" | "end"): Edge {
  const { node, box } = piece;
  if (!piece.starts || !piece.ends) {
    const words = [...node.data.matchAll(/\S+/g)];
    const range = document.createRange();
    range.setStart(node, 0);
    const at = (i: number): Edge => {
      if (i === 0) return { i, x: box.left };
      range.setEnd(node, i);
      return { i, x: box.left + range.getBoundingClientRect().width };
    };
    piece.starts = [...words.map((m) => at(m.index)), { i: node.data.length, x: box.right }];
    piece.ends = [{ i: 0, x: box.left }, ...words.map((m) => at(m.index + m[0].length))];
  }
  const edges = side === "start" ? piece.starts : piece.ends;
  if (x <= box.left) return edges[0];
  if (x >= box.right) return edges[edges.length - 1];
  return edges.reduce((best, e) => (Math.abs(e.x - x) < Math.abs(best.x - x) ? e : best));
}

/** Some words of a page, from one place in the text to another. */
export interface TextAlong {
  start: { piece: Piece; at: Edge };
  end: { piece: Piece; at: Edge };
  /** The piece of text nearest to the middle of the line. */
  box: Box;
}

const isEmpty = ({ pieces }: PageText, { start, end }: TextAlong) =>
  start.piece === end.piece
    ? !start.piece.node.data.slice(start.at.i, end.at.i).trim()
    : start.piece.k > end.piece.k || (end.piece.k - start.piece.k === 1 && !(pieces[start.piece.k].node.data.slice(start.at.i) + end.piece.node.data.slice(0, end.at.i)).trim());

const gap = (p: Piece, x: number) => Math.max(p.box.left - x, 0, x - p.box.right);

/**
 * The words along a line drawn from `a` to `b` (on the page), snapped to whole words: on one line of text,
 * or from one to another like a text selection. `under`: the line runs below the words rather than over them.
 * Null where there is no text.
 */
export function textAlong(text: PageText, a: Point, b: Point, under: boolean): TextAlong | null {
  const { pieces, size } = text;
  const nearest = (p: Point): Piece | null => {
    let best: Piece | null = null;
    let off = Infinity;
    for (const l of pieces) {
      const { left, right, top, bottom, height } = l.box;
      const dx = Math.max(left - p.x, 0, p.x - right);
      // A line under the words is already level with the top of the next ones: aim a little higher.
      const y = under ? p.y - height * 0.3 : p.y;
      const dy = Math.max(top - y, 0, y - bottom);
      if (dy > height * 0.8 || dx > height * 4) continue;
      const d = dx + dy * 4 + Math.abs((top + bottom) / 2 - y) * 0.1;
      if (d < off) [best, off] = [l, d];
    }
    return best;
  };
  if (Math.abs(a.y - b.y) < size * 0.9) {
    // One line of text, drawn by hand: not quite level, from either side, maybe a bit too far.
    const [from, to] = a.x <= b.x ? [a, b] : [b, a];
    const middle = nearest({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    if (!middle) return null;
    const { box } = middle;
    const level = (box.top + box.bottom) / 2;
    const row = pieces.filter((p) => Math.abs((p.box.top + p.box.bottom) / 2 - level) < box.height * 0.5).sort((p, q) => p.box.left - q.box.left);
    // Up to the gap between two columns, which is wider than any gap between words.
    let first = row.indexOf(middle);
    let last = first;
    while (first > 0 && row[first].box.left - row[first - 1].box.right < size) first--;
    while (last < row.length - 1 && row[last + 1].box.left - row[last].box.right < size) last++;
    const line = row.slice(first, last + 1);
    const at = (x: number) => line.reduce((best, p) => (gap(p, x) < gap(best, x) ? p : best));
    const start = at(from.x);
    const end = at(to.x);
    const found = { start: { piece: start, at: wordEdge(start, from.x, "start") }, end: { piece: end, at: wordEdge(end, to.x, "end") }, box };
    if (!isEmpty(text, found)) return found;
    // Shorter than half a word: the word it is at.
    const x = (from.x + to.x) / 2;
    const piece = at(x);
    wordEdge(piece, x, "end");
    const n = Math.max(0, piece.ends!.slice(1).findIndex((e) => e.x >= x));
    return piece.ends!.length > 1 ? { start: { piece, at: piece.starts![n] }, end: { piece, at: piece.ends![n + 1] }, box } : null;
  }
  const [from, to] = a.y <= b.y ? [a, b] : [b, a];
  const p = nearest(from);
  const q = nearest(to);
  if (!p || !q) return null;
  const [start, sx, end, ex] = p.k <= q.k ? [p, from.x, q, to.x] : [q, to.x, p, from.x];
  const found = { start: { piece: start, at: wordEdge(start, sx, "start") }, end: { piece: end, at: wordEdge(end, ex, "end") }, box: p.box };
  return isEmpty(text, found) ? null : found;
}

/** Where those words are, from what was measured before (to show while drawing). */
export function boxesOf({ pieces }: PageText, { start, end }: TextAlong): Box[] {
  return pieces.slice(start.piece.k, end.piece.k + 1).map((p) => {
    const left = p === start.piece ? start.at.x : p.box.left;
    const right = p === end.piece ? end.at.x : p.box.right;
    return { ...p.box, left, right, width: Math.max(0, right - left) };
  });
}

/** The same words as a range of the document (to save). */
export function rangeOf({ start, end }: TextAlong): Range {
  const range = document.createRange();
  range.setStart(start.piece.node, start.at.i);
  range.setEnd(end.piece.node, end.at.i);
  return range;
}

/** Long, straight and level enough to be an underline; `unit`: one PDF point in the units of `points`. */
export function isStraight(points: Point[], unit: number): boolean {
  const a = points[0];
  const b = points[points.length - 1];
  const length = Math.abs(b.x - a.x);
  if (length < 36 * unit || Math.abs(b.y - a.y) > length * 0.1 + 2 * unit) return false;
  let path = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (Math.abs(p.y - (a.y + ((b.y - a.y) * (p.x - a.x)) / (b.x - a.x))) > 4 * unit) return false;
    if (i) path += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
  }
  return path <= length * 1.25; // not back and forth
}

/** The words a straight pen line runs just below, for most of its length; not those it runs through. */
export function underlinedText(text: PageText, a: Point, b: Point): TextAlong | null {
  const found = textAlong(text, a, b, true);
  if (!found) return null;
  const { box } = found;
  const y = (a.y + b.y) / 2;
  if (y < box.top + box.height * 0.72 || y > box.bottom + box.height * 0.55) return null;
  const boxes = boxesOf(text, found);
  const width = Math.max(...boxes.map((r) => r.right)) - Math.min(...boxes.map((r) => r.left));
  const length = Math.abs(b.x - a.x);
  return width > length * 0.6 && width < length * 1.6 ? found : null;
}
