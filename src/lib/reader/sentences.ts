// A sentence ends at . ! ? before a capital/number, but not after "Fig." "Eq." "et al." "e.g." an
// initial ("J."), nor after the label a caption starts with ("Fig. 1. Overview…").
const SENTENCE_END =
  /(?<!\b(?:Fig|Figs|Eq|Eqs|Sec|Secs|Tab|Ref|Refs|No|Nos|vs|cf|al|resp|approx|Dr|Prof|Mr|Ms|St|Jr|Inc|Ltd|[A-Z]|e\.g|i\.e)\.)(?<!^[IVX]{1,5}\.)(?<!^(?:Fig|Figure|Table|Tab|Algorithm)\.?\s*\d+[.:])(?<=[.!?])\s+(?=[A-Z0-9(["“])/;

/** Separates a page's prose from its figure/table text in the stored page text (see `pageTextOf`). */
export const ASIDE_MARK = "\f";

/** A line of its own in the stored page text: text after it doesn't continue the text before it. */
export const BREAK_MARK = "\u2029";

/** The prose of a stored page text: what page translation works on. */
export const proseOf = (page: string) => page.split(ASIDE_MARK)[0];

/**
 * Splits a page's extracted text (its prose; figure and table text isn't translated) into sentences — the units page translation works in.
 * Shared by the server (numbered prompt) and the client (how many parts to translate in parallel).
 * Short title-like lines (headings) stay on their own.
 */
export function pageSentences(page: string): string[] {
  const lines = proseOf(page)
    // The arXiv stamp printed sideways in the margin ("arXiv:2610.36685v1 [cs.RO] 27 Oct 2026")
    // is extracted glued to the body text.
    .replace(/arXiv:\d{4}\.\d{4,5}(v\d+)?\s*\[[^\]\n]{1,24}\]\s*\d{1,2}\s+[A-Z][a-z]{2,8}\s+\d{4}/g, "\n")
    .replace(/([a-z])-\n([a-z])/g, "$1$2")
    .split("\n")
    .map((l) => (l === BREAK_MARK ? l : l.trim()))
    .filter(Boolean);
  const blocks: string[] = [];
  let cur = "";
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (line === BREAK_MARK) {
      if (cur) blocks.push(cur);
      cur = "";
      continue;
    }
    // A running header ("CHI '26, April 13–17, 2026, …, Kimin Lee") is the first line, and a footer is
    // a bare page number ("2", "2/14") on the last line; kept apart so they don't merge into the body.
    const header =
      k === 0 &&
      lines.length > 3 &&
      (!/[.!?:;]$/.test(line) || /https?:\/\/|www\./i.test(line)) &&
      /\d/.test(line) &&
      !/^(fig(ure)?|table|tab|algorithm)\.?\s*\d/i.test(line) &&
      line.length < 200;
    const footer = k === lines.length - 1 && /^[\divxlc]{1,4}(\s*\/\s*\d{1,4})?$/i.test(line);
    const edge = header || footer;
    if (edge) {
      if (cur) blocks.push(cur);
      blocks.push(line);
      cur = "";
      continue;
    }
    const heading =
      line.length < 70 &&
      !/[.!?:;,]$/.test(line) &&
      line.split(/\s+/).length <= 8 &&
      // "3.1 Method", "Related Work", and IEEE-style "I. INTRODUCTION" / "A. Data Collection"
      /^(\d+(\.\d+)*\.?\s+[A-Z]|[IVX]{1,5}\.\s+[A-Z]|[A-H]\.\s+[A-Z]|[A-Z][A-Za-z-]+(\s+[A-Z][A-Za-z-]+){0,6}$)/.test(line);
    // "Abstract—…" / "Index Terms—…" and captions ("Fig. 1. …") start a new paragraph.
    const section =
      /^(abstract|index terms|keywords|ccs concepts)\b/i.test(line) || /^(fig(ure)?|table|tab|algorithm)\.?\s*\d+[.:]\s/i.test(line);
    if (section && !heading) {
      if (cur) blocks.push(cur);
      cur = line;
    } else if (heading) {
      if (cur) blocks.push(cur);
      blocks.push(line);
      cur = "";
    } else cur = cur ? `${cur} ${line}` : line;
  }
  if (cur) blocks.push(cur);
  return blocks
    .flatMap((b) => b.replace(/\s+/g, " ").split(SENTENCE_END))
    .map((s) => s.trim())
    .filter((s) => s.length > 1);
}

/** Splits n sentences into `parts` contiguous ranges [start, end) of about the same size. */
export function partRange(n: number, parts: number, part: number): [number, number] {
  const size = Math.ceil(n / parts);
  return [Math.min(n, part * size), Math.min(n, (part + 1) * size)];
}

/** How many parallel parts a page of n sentences is translated in. */
export const partsFor = (n: number) => Math.max(1, Math.min(4, Math.ceil(n / 14)));
