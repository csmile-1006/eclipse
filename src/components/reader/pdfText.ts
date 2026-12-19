import type { PDFDocumentProxy } from "pdfjs-dist";
import { ASIDE_MARK, BREAK_MARK } from "@/lib/reader/sentences";

/** The parts of a pdf.js text item this file reads. */
export interface RawItem {
  str: string;
  transform: number[];
  width: number;
  hasEOL?: boolean;
}

/** Font size of a pdf.js text item (its transform's scale). */
export function itemFontSize(transform: number[]): number {
  const [a, b, , d] = transform;
  return Math.hypot(a, b) || Math.abs(d) || 10;
}

const sideways = (t: number[]) => Math.abs(t[1]) > Math.abs(t[0]) * 0.2 || Math.abs(t[2]) > Math.abs(t[3]) * 0.2;

const bodyCache = new WeakMap<PDFDocumentProxy, Promise<number>>();

/**
 * The paper's body font size: the size most of its characters are set in, over the whole document
 * (a single page can be mostly figure text).
 */
export function bodyFontSize(pdf: PDFDocumentProxy): Promise<number> {
  const hit = bodyCache.get(pdf);
  if (hit) return hit;
  const p = (async () => {
    const n = pdf.numPages;
    const step = Math.max(1, Math.ceil(n / 40));
    const chars = new Map<number, number>();
    for (let i = 1; i <= n; i += step) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      for (const it of tc.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        const size = Math.round(itemFontSize(it.transform as number[]) * 2) / 2;
        chars.set(size, (chars.get(size) ?? 0) + it.str.length);
      }
    }
    let best = 0;
    let most = 0;
    for (const [size, count] of chars) if (count > most) [best, most] = [size, count];
    return best || 10;
  })();
  p.catch(() => bodyCache.delete(pdf));
  bodyCache.set(pdf, p);
  return p;
}

type Stream = "main" | "minor" | "aside" | "drop";

/**
 * What each text item of a page is:
 * - `drop`: far smaller than the body — text inside figures, often not even visible (a figure made from a
 *   larger PDF keeps all of that PDF's text, clipped away but still in the page).
 * - `aside`: small text on a line of its own — figure labels, small tables. Kept for the AI to read, but
 *   apart from the prose, which it would otherwise split mid-sentence, and not translated.
 * - `minor`: somewhat smaller lines — captions, footnotes.
 * - `main`: body text, with the sub/superscripts and small caps on its lines.
 */
function streams(items: RawItem[], body: number): Stream[] {
  const sizes = items.map((it) => itemFontSize(it.transform));
  // Words (not symbols: a large check-mark glyph inside a figure is no line of prose).
  const word = items.map((it, i) => sizes[i] >= body * 0.78 && /[\p{L}\p{N}]/u.test(it.str) && !sideways(it.transform));
  /** The largest word right before or after this item, on its line and in the text. Small text printed over
   *  words is a figure's hidden text, not part of that line. */
  const beside = (i: number) => {
    const it = items[i];
    const [x, y] = [it.transform[4], it.transform[5]];
    let best = 0;
    for (let k = Math.max(0, i - 4); k <= Math.min(items.length - 1, i + 4); k++) {
      if (k === i || !word[k]) continue;
      const a = items[k];
      const [ax, ay] = [a.transform[4], a.transform[5]];
      const overlap = Math.min(ax + a.width, x + it.width) - Math.max(ax, x);
      if (Math.abs(ay - y) <= body * 0.8 && overlap >= -body && overlap <= body * 0.3) best = Math.max(best, sizes[k]);
    }
    return best;
  };
  const kind = items.map((it, i): Stream => {
    const size = sizes[i];
    // Icons (private-use glyphs: check marks, arrows inside figures) aren't text.
    if (/\p{Co}/u.test(it.str) && !/[\p{L}\p{N}]/u.test(it.str)) return "drop";
    if (size >= body * 0.95 || sideways(it.transform)) return "main";
    const next = beside(i);
    if (next >= body * 0.95) return "main";
    if (size >= body * 0.78 || next) return "minor";
    if (size < body * 0.6) return "drop";
    return "aside";
  });
  // Small text set as running lines (a reference list or notes in a small font) is prose after all: a line of
  // 55+ characters, or a line next to one. Figure labels and small tables are short lines.
  const lines: { ids: number[]; chars: number; y: number; size: number }[] = [];
  kind.forEach((k, i) => {
    if (k === "drop") return;
    const y = items[i].transform[5];
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - y) <= sizes[i] * 0.5) {
      last.ids.push(i);
      last.chars += items[i].str.trim().length;
    } else lines.push({ ids: [i], chars: items[i].str.trim().length, y, size: sizes[i] });
  });
  const long = lines.map((l) => l.chars >= 55);
  lines.forEach((l, n) => {
    if (!l.ids.some((i) => kind[i] === "aside")) return;
    const near = (m: number) => long[m] && Math.abs(lines[m].y - l.y) <= l.size * 2.5;
    if (long[n] || (n > 0 && near(n - 1)) || (n < lines.length - 1 && near(n + 1)))
      l.ids.forEach((i) => kind[i] === "aside" && (kind[i] = "minor"));
  });
  // Tiny text right beside other text on its line (a subscript of a superscript) goes with that text.
  kind.forEach((k, i) => {
    if (k !== "drop" || !/[\p{L}\p{N}]/u.test(items[i].str) || sizes[i] < body * 0.3) return;
    const it = items[i];
    for (let n = Math.max(0, i - 3); n <= Math.min(items.length - 1, i + 3); n++) {
      const a = items[n];
      if (n === i || kind[n] === "drop" || kind[n] === "aside" || sizes[n] < body * 0.6 || !/[\p{L}\p{N}]/u.test(a.str)) continue;
      const overlap = Math.min(a.transform[4] + a.width, it.transform[4] + it.width) - Math.max(a.transform[4], it.transform[4]);
      if (Math.abs(a.transform[5] - it.transform[5]) <= body * 0.8 && overlap >= -body * 0.5 && overlap <= body * 0.3) {
        kind[i] = kind[n];
        break;
      }
    }
  });
  // Spaces (and empty line ends) go with the text before them, whatever their size.
  items.forEach((it, i) => {
    if (!it.str.trim() && i > 0) kind[i] = kind[i - 1];
  });
  return kind;
}

/**
 * The page's items in reading order: `prose` (translated) and `aside` (figure/table text).
 * - Sideways text in the margin (the arXiv stamp) is left out — unless most of the page is sideways (a rotated table).
 * - Captions and footnotes placed in the middle of a sentence (a figure floated into a paragraph) move to the end,
 *   so the sentence reads on.
 */
export function readingOrder(
  items: RawItem[],
  body: number,
): { prose: number[]; aside: number[]; breaks: Set<number> } {
  const total = items.reduce((n, it) => n + it.str.length, 0);
  const turned = items.reduce((n, it) => n + (sideways(it.transform) ? it.str.length : 0), 0);
  const skipSideways = turned < total * 0.3;
  const kind = streams(items, body);
  const aside: number[] = [];
  const runs: { minor: boolean; ids: number[] }[] = [];
  // A caption set in the body size ("Figure 3: …" starting a line, and the lines right under it) is minor too.
  let caption: { y: number; size: number } | null = null;
  let prev: RawItem | null = null;
  items.forEach((it, i) => {
    let k = kind[i];
    if (k === "drop" || (skipSideways && sideways(it.transform))) return;
    if (k === "aside") return void aside.push(i);
    const y = it.transform[5];
    const size = itemFontSize(it.transform);
    if (it.str.trim()) {
      const lineStart = !prev || prev.hasEOL || Math.abs(prev.transform[5] - y) > size * 0.5;
      if (lineStart && /^\s*(Figure|Fig\.|Table|Tab\.|Algorithm)\s*\d+[.:]/.test(it.str)) caption = { y, size };
      else if (caption && Math.abs(caption.y - y) > caption.size * 0.5) {
        caption = Math.abs(caption.y - y) <= caption.size * 1.35 ? { y, size: caption.size } : null;
      }
      prev = it;
    }
    if (caption) k = "minor";
    const last = runs[runs.length - 1];
    // Spaces stay with the run they're in.
    if (last && (last.minor === (k === "minor") || !it.str.trim())) last.ids.push(i);
    else runs.push({ minor: k === "minor", ids: [i] });
  });
  const text = (r: { ids: number[] }) => r.ids.map((i) => items[i].str).join("").trim();
  // A short body-size label between small lines (a large word inside a figure) goes with them.
  for (let k = runs.length - 2; k >= 1; k--) {
    if (!runs[k].minor && runs[k - 1].minor && runs[k + 1].minor && text(runs[k]).length < 25) {
      runs[k - 1].ids.push(...runs[k].ids, ...runs[k + 1].ids);
      runs.splice(k, 2);
    }
  }
  const prose: number[] = [];
  const moved: number[][] = [];
  runs.forEach((r, k) => {
    const before = runs[k - 1];
    const after = runs[k + 1];
    const interrupts =
      r.minor &&
      before &&
      after &&
      !/[.!?:;]["”’')\]]?$/.test(text(before)) &&
      /^[a-z(]/.test(text(after));
    if (interrupts) moved.push(r.ids);
    else prose.push(...r.ids);
  });
  // Before the page number at the foot of the page, if there is one.
  let at = prose.length;
  const filled = prose.filter((i) => items[i].str.trim());
  const foot = items[filled[filled.length - 1]];
  const above = items[filled[filled.length - 2]];
  if (foot && above && /^(\d{1,4}|[ivxlc]{1,6})$/i.test(foot.str.trim()) && foot.transform[5] !== above.transform[5])
    at = prose.indexOf(filled[filled.length - 1]);
  prose.splice(at, 0, ...moved.flat());
  // Each moved run starts a new paragraph.
  return { prose, aside, breaks: new Set(moved.map((r) => r[0])) };
}

/** A page's text for the AI: prose in reading order, then the figure/table text after `ASIDE_MARK`. */
export function pageTextOf(items: RawItem[], body: number): string {
  const { prose, aside, breaks } = readingOrder(items, body);
  const join = (ids: number[]) => {
    let t = "";
    let last: RawItem | null = null;
    for (const i of ids) {
      const item = items[i];
      if (breaks.has(i) && t) t = `${t.trimEnd()}\n${BREAK_MARK}\n`;
      const [x, f] = [item.transform[4], item.transform[5]];
      const size = itemFontSize(item.transform);
      if (item.str && last && t && !/\s$/.test(t)) {
        // A jump elsewhere on the page with no line end in between (body → moved caption) is a new line;
        // a gap on the same line ("(a) …   (b) …") is a space.
        if (Math.abs(f - last.transform[5]) > size * 1.5) t += "\n";
        else if (x - (last.transform[4] + last.width) > size * 0.5) t += " ";
      }
      if (item.str) last = item;
      t += item.str + (item.hasEOL ? "\n" : "");
    }
    return t.replace(/[ \t]+\n/g, "\n").trim();
  };
  const rest = join(aside);
  return join(prose) + (rest ? `\n${ASIDE_MARK}\n${rest}` : "");
}
