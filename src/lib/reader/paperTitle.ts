/** Shared title helpers (client and server). */

const ARXIV_RE = /(?:^|[^\d.])(\d{4}\.\d{4,5})(?:v\d+)?(?![\d])/;

/** arXiv id found in a URL, file name or title ("1608.07187v4.pdf" → "1608.07187"). */
export function arxivIdOf(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = t ? ARXIV_RE.exec(t) : null;
    if (m) return m[1];
  }
  return null;
}

/** A title that is really just the file name ("1608.07187v4", "paper_final_v2", "download"). */
export function isPlaceholderTitle(title: string, fileName: string): boolean {
  const t = title.trim();
  const base = fileName.replace(/\.pdf$/i, "").trim();
  if (!t || t === base || t.length < 4) return true;
  if (/^(arxiv[:_ ]?)?\d{4}\.\d{4,5}(v\d+)?$/i.test(t)) return true;
  // Publisher ids in PDF metadata: "PII: 0004-3702(94)00017-U", "doi:10.1016/…", "S0004370294000170".
  if (/^(pii|doi|issn|isbn)\s*[:.]/i.test(t) || /^10\.\d{4,}\//.test(t) || /^s?\d{4}-?\d{3,}/i.test(t)) return true;
  // Mostly digits and punctuation, not words.
  if ((t.match(/\p{L}/gu) ?? []).length < t.length * 0.5) return true;
  if (/^(download|document|paper|untitled|file|fulltext|main|manuscript)(\s*\(\d+\))?$/i.test(t)) return true;
  // No spaces but digits/underscores: a generated file name, not a title.
  return !/\s/.test(t) && /[\d_]/.test(t);
}

/** A title the reader typed, or one kept in Zotero: never replaced by a guess or a lookup. */
export const isFixedTitle = (source: string | undefined) => source === "user" || source === "zotero";

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

/** Do two titles describe the same paper? (word overlap) */
export function sameTitle(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / Math.max(x.size, y.size) >= 0.7;
}
