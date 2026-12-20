import "server-only";
import { sameTitle } from "./paperTitle";
import { readCache, saveCache } from "./storage";
import type { PaperLookup } from "./types";

const UA = { "user-agent": "Eclipse/1.0 (local paper reader)" };
const S2_FIELDS = "paperId,title,authors,year,venue,abstract,tldr,citationCount,externalIds,openAccessPdf,url";

interface S2Paper {
  paperId?: string;
  title?: string;
  authors?: { name: string }[];
  year?: number;
  venue?: string;
  abstract?: string | null;
  tldr?: { text?: string } | null;
  citationCount?: number;
  externalIds?: { ArXiv?: string; DOI?: string };
  openAccessPdf?: { url?: string } | null;
  url?: string;
}

const EMPTY: PaperLookup = {
  found: false,
  title: null,
  authors: [],
  year: null,
  venue: null,
  abstract: null,
  tldr: null,
  citationCount: null,
  url: null,
  pdfUrl: null,
  arxivId: null,
  source: null,
};

export function fromS2(p: S2Paper): PaperLookup {
  const arxivId = p.externalIds?.ArXiv ?? null;
  return {
    found: true,
    title: p.title ?? null,
    authors: (p.authors ?? []).map((a) => a.name),
    year: p.year ?? null,
    venue: p.venue || null,
    abstract: p.abstract ?? null,
    tldr: p.tldr?.text ?? null,
    citationCount: p.citationCount ?? null,
    url: arxivId ? `https://arxiv.org/abs/${arxivId}` : (p.url ?? null),
    pdfUrl: p.openAccessPdf?.url || (arxivId ? `https://arxiv.org/pdf/${arxivId}` : null),
    arxivId,
    source: "semanticscholar",
  };
}

export async function getJson<T>(url: string): Promise<T | null> {
  // Optional free key from semanticscholar.org raises the shared rate limit.
  const headers: Record<string, string> = { ...UA };
  if (process.env.S2_API_KEY && url.includes("semanticscholar.org")) headers["x-api-key"] = process.env.S2_API_KEY;
  let res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  // The free shared limit answers 429 in bursts: back off a little, twice.
  for (const wait of [1500, 3000]) {
    if (res.status !== 429) break;
    await new Promise((r) => setTimeout(r, wait));
    res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return (await res.json()) as T;
}

export async function semanticScholar(q: { arxivId?: string; doi?: string; pmcid?: string; title?: string }): Promise<PaperLookup | null> {
  const base = "https://api.semanticscholar.org/graph/v1/paper";
  if (q.pmcid) {
    const p = await getJson<S2Paper>(`${base}/PMCID:${encodeURIComponent(q.pmcid.replace(/^PMC/i, ""))}?fields=${S2_FIELDS}`);
    if (p) return fromS2(p);
  }
  if (q.arxivId) {
    const p = await getJson<S2Paper>(`${base}/arXiv:${encodeURIComponent(q.arxivId)}?fields=${S2_FIELDS}`);
    if (p) return fromS2(p);
  }
  if (q.doi) {
    const p = await getJson<S2Paper>(`${base}/DOI:${encodeURIComponent(q.doi)}?fields=${S2_FIELDS}`);
    if (p) return fromS2(p);
  }
  if (q.title) {
    const r = await getJson<{ data?: S2Paper[] }>(`${base}/search/match?query=${encodeURIComponent(q.title)}&fields=${S2_FIELDS}`);
    const p = r?.data?.[0];
    if (p) return fromS2(p);
  }
  return null;
}

// arXiv asks for at most one API request every 3 seconds; queue them so a page full of citations
// doesn't get "429 Too Many Requests".
type ArxivJob = { url: string; resolve: (r: Response) => void; reject: (e: unknown) => void };
const arxivJobs: { urgent: ArxivJob[]; normal: ArxivJob[] } = { urgent: [], normal: [] };
let arxivBusy = false;
async function arxivPump() {
  if (arxivBusy) return;
  arxivBusy = true;
  try {
    for (;;) {
      const job = arxivJobs.urgent.shift() ?? arxivJobs.normal.shift();
      if (!job) break;
      try {
        job.resolve(await fetch(job.url, { headers: UA, signal: AbortSignal.timeout(10000) }));
      } catch (e) {
        job.reject(e);
      }
      await new Promise((r) => setTimeout(r, 3100));
    }
  } finally {
    arxivBusy = false;
  }
}
/** `urgent`: a reader clicked "원문 보기" — goes ahead of background metadata lookups. */
export function arxivFetch(url: string, urgent = false): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    (urgent ? arxivJobs.urgent : arxivJobs.normal).push({ url, resolve, reject });
    void arxivPump();
  });
}

/** arXiv's Atom API: used when Semantic Scholar is rate-limited or has no match. */
export async function arxiv(q: { arxivId?: string; title?: string }, urgent = false): Promise<PaperLookup | null> {
  const query = q.arxivId
    ? `id_list=${encodeURIComponent(q.arxivId)}`
    : q.title
      ? `search_query=${encodeURIComponent(`ti:"${q.title.replace(/"/g, "")}"`)}&max_results=1`
      : null;
  if (!query) return null;
  const res = await arxivFetch(`https://export.arxiv.org/api/query?${query}`, urgent);
  if (!res.ok) throw new Error(`arxiv ${res.status}`);
  const xml = await res.text();
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1];
  if (!entry) return null;
  const pick = (t: string) => new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(entry)?.[1]?.replace(/\s+/g, " ").trim() ?? null;
  const idUrl = pick("id") ?? "";
  const id = /abs\/([^v\s]+)(v\d+)?/.exec(idUrl)?.[1] ?? q.arxivId ?? null;
  const title = pick("title");
  if (!title || /^Error$/i.test(title)) return null;
  const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim());
  const published = pick("published");
  return {
    found: true,
    title,
    authors,
    year: published ? Number(published.slice(0, 4)) : null,
    venue: "arXiv",
    abstract: pick("summary"),
    tldr: null,
    citationCount: null,
    url: id ? `https://arxiv.org/abs/${id}` : idUrl || null,
    pdfUrl: id ? `https://arxiv.org/pdf/${id}` : null,
    arxivId: id,
    source: "arxiv",
  };
}

/** arXiv registers every paper's DOI with DataCite, which still answers when the two services above are busy. */
async function datacite(arxivId: string): Promise<PaperLookup | null> {
  const r = await getJson<{
    data?: {
      attributes?: {
        titles?: { title?: string }[];
        creators?: { name?: string; givenName?: string; familyName?: string }[];
        publicationYear?: number;
        descriptions?: { description?: string; descriptionType?: string }[];
      };
    };
  }>(`https://api.datacite.org/dois/10.48550/arxiv.${encodeURIComponent(arxivId)}`);
  const a = r?.data?.attributes;
  const title = a?.titles?.[0]?.title?.replace(/\s+/g, " ").trim();
  if (!title) return null;
  return {
    ...EMPTY,
    found: true,
    title,
    authors: (a?.creators ?? []).map((c) => (c.givenName && c.familyName ? `${c.givenName} ${c.familyName}` : (c.name ?? ""))).filter(Boolean),
    year: a?.publicationYear ?? null,
    venue: "arXiv",
    abstract: a?.descriptions?.find((d) => d.descriptionType === "Abstract")?.description ?? null,
    url: `https://arxiv.org/abs/${arxivId}`,
    pdfUrl: `https://arxiv.org/pdf/${arxivId}`,
    arxivId,
    source: "arxiv",
  };
}

/**
 * Looks up a cited paper by arXiv ID, DOI or title. Results (including misses) are cached
 * on disk so reopening a paper does not hit the APIs again.
 */
export async function lookupPaper(q: { arxivId?: string; doi?: string; title?: string }): Promise<PaperLookup> {
  const key = JSON.stringify([q.arxivId ?? "", q.doi ?? "", (q.title ?? "").toLowerCase().replace(/\W+/g, " ").trim()]);
  const cache = await readCache<Record<string, PaperLookup & { at: number }>>("lookup-cache", {});
  const hit = cache[key];
  if (hit && (hit.found || Date.now() - hit.at < 24 * 3600_000)) return hit;

  let result: PaperLookup | null = null;
  const errors: string[] = [];
  try {
    result = await semanticScholar(q);
  } catch (e) {
    errors.push((e as Error).message);
  }
  if (!result) {
    try {
      result = await arxiv(q);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (!result && q.arxivId) {
    try {
      result = await datacite(q.arxivId);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (!result && errors.length >= 2) throw new Error(`논문 정보를 가져오지 못했어요 (${errors.join(", ")})`);
  const value = result ?? EMPTY;
  const fresh = await readCache<Record<string, PaperLookup & { at: number }>>("lookup-cache", {});
  fresh[key] = { ...value, at: Date.now() };
  await saveCache("lookup-cache", fresh);
  return value;
}

// ---------- related papers ----------

export interface RelatedPapers {
  base: PaperLookup | null; // this paper as Semantic Scholar knows it
  recommended: PaperLookup[];
  citing: PaperLookup[];
  source: "semanticscholar" | "arxiv" | null;
  at: number;
}

const STOP = new Set(
  "a all an and are as at be by can do does for from in into is it need not of on or our the to towards via with using we what when how new based learning model models you your"
    .split(" "),
);

/** arXiv full-text search on the title's key words: a rough fallback when Semantic Scholar is unavailable. */
async function arxivSimilar(title: string, selfId: string | null, terms: string[] = []): Promise<PaperLookup[]> {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .slice(0, 6);
  // Key phrases (from the keyword dictionary) find topical neighbours far better than title words.
  const phrases = terms
    .map((t) => t.replace(/\([^)]*\)/g, "").replace(/["\\]/g, "").trim())
    .filter((t) => t.length > 2 && t.length < 60)
    .slice(0, 4)
    .map((t) => `all:"${t}"`);
  const queries = [
    phrases.length >= 2 ? `${phrases[0]} AND (${phrases.slice(1).join(" OR ")})` : "",
    phrases.length ? phrases.join(" OR ") : "",
    words.length ? words.map((w) => `all:${w}`).join(" AND ") : "",
    words.length > 1 ? words.slice(0, 3).map((w) => `all:${w}`).join(" AND ") : "",
  ].filter(Boolean);
  if (queries.length === 0) return [];
  const out: PaperLookup[] = [];
  for (const query of queries) {
    const res = await arxivFetch(
      `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(query)}&max_results=12&sortBy=relevance`,
    );
    if (!res.ok) throw new Error(`arxiv ${res.status}`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const entry = m[1];
      const pick = (t: string) => new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(entry)?.[1]?.replace(/\s+/g, " ").trim() ?? null;
      const id = /abs\/([^v\s<]+)/.exec(pick("id") ?? "")?.[1] ?? null;
      const t = pick("title");
      if (!t || !id || id === selfId || out.some((o) => o.arxivId === id)) continue;
      const published = pick("published");
      out.push({
        found: true,
        title: t,
        authors: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((n) => n[1].trim()),
        year: published ? Number(published.slice(0, 4)) : null,
        venue: "arXiv",
        abstract: pick("summary"),
        tldr: null,
        citationCount: null,
        url: `https://arxiv.org/abs/${id}`,
        pdfUrl: `https://arxiv.org/pdf/${id}`,
        arxivId: id,
        source: "arxiv",
      });
    }
    if (out.length >= 6) break;
  }
  return out.slice(0, 12);
}

/** Recommendations and citing papers for a paper (Semantic Scholar), with an arXiv-search fallback. */
export async function relatedPapers(q: { arxivId?: string; title: string; terms?: string[] }): Promise<RelatedPapers> {
  const errors: string[] = [];
  try {
    const base = await semanticScholarRaw(q);
    if (base?.paperId) {
      const fields = "paperId,title,authors,year,venue,abstract,tldr,citationCount,externalIds,openAccessPdf,url";
      const [rec, cit] = await Promise.all([
        getJson<{ recommendedPapers?: S2Paper[] }>(
          `https://api.semanticscholar.org/recommendations/v1/papers/forpaper/${base.paperId}?from=all-cs&limit=12&fields=${fields}`,
        ).catch((e: Error) => (errors.push(e.message), null)),
        getJson<{ data?: { citingPaper: S2Paper }[] }>(
          `https://api.semanticscholar.org/graph/v1/paper/${base.paperId}/citations?limit=40&fields=${fields}`,
        ).catch((e: Error) => (errors.push(e.message), null)),
      ]);
      const recommended = (rec?.recommendedPapers ?? []).filter((p) => p.title).map(fromS2);
      const citing = (cit?.data ?? [])
        .map((d) => d.citingPaper)
        .filter((p) => p?.title)
        .map(fromS2)
        .sort((a, b) => (b.citationCount ?? 0) - (a.citationCount ?? 0))
        .slice(0, 20);
      if (recommended.length || citing.length)
        return { base: fromS2(base), recommended, citing, source: "semanticscholar", at: Date.now() };
    }
  } catch (e) {
    errors.push((e as Error).message);
  }
  try {
    // A paper that was never opened may still be titled after its file name ("1706.03762").
    let title = q.title;
    if (q.arxivId && (!/[a-z]{3}/i.test(title) || title.includes(q.arxivId))) title = (await arxiv({ arxivId: q.arxivId }))?.title ?? title;
    const recommended = await arxivSimilar(title, q.arxivId ?? null, q.terms);
    return { base: null, recommended, citing: [], source: "arxiv", at: Date.now() };
  } catch (e) {
    errors.push((e as Error).message);
  }
  throw new Error(`관련 논문을 가져오지 못했어요 (${errors.join(", ")})`);
}

async function semanticScholarRaw(q: { arxivId?: string; title: string }): Promise<S2Paper | null> {
  const base = "https://api.semanticscholar.org/graph/v1/paper";
  if (q.arxivId) {
    const p = await getJson<S2Paper>(`${base}/arXiv:${encodeURIComponent(q.arxivId)}?fields=${S2_FIELDS}`);
    if (p) return p;
  }
  const r = await getJson<{ data?: S2Paper[] }>(`${base}/search/match?query=${encodeURIComponent(q.title)}&fields=${S2_FIELDS}`);
  return r?.data?.[0] ?? null;
}

// ---------- where to read a paper ----------

/** arXiv title search on the title's main words (when the exact phrase doesn't match, e.g. punctuation). */
async function arxivByWords(title: string): Promise<PaperLookup | null> {
  const words = (title.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).slice(0, 7);
  if (words.length < 2) return null;
  const q = words.map((w) => `ti:${w}`).join(" AND ");
  const res = await arxivFetch(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&max_results=5`, true);
  if (!res.ok) return null;
  const xml = await res.text();
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const t = /<title>([\s\S]*?)<\/title>/.exec(m[1])?.[1]?.replace(/\s+/g, " ").trim();
    const id = /abs\/([^v\s<]+)/.exec(/<id>([\s\S]*?)<\/id>/.exec(m[1])?.[1] ?? "")?.[1];
    if (t && id && sameTitle(t, title))
      return { ...EMPTY, found: true, title: t, url: `https://arxiv.org/abs/${id}`, pdfUrl: `https://arxiv.org/pdf/${id}`, arxivId: id, source: "arxiv" };
  }
  return null;
}

/**
 * The best page to read a paper on: arXiv for arXiv papers, the DOI landing page, the link in the
 * reference, or — for a bare title — an arXiv / Semantic Scholar match, falling back to Google Scholar.
 */
export async function resolvePaperUrl(q: { arxivId?: string; doi?: string; url?: string; title?: string }): Promise<string> {
  if (q.arxivId) return `https://arxiv.org/abs/${q.arxivId}`;
  if (q.doi) return `https://doi.org/${q.doi}`;
  if (q.url && /^https?:\/\//i.test(q.url)) return q.url;
  const title = (q.title ?? "").trim();
  const scholar = `https://scholar.google.com/scholar?q=${encodeURIComponent(title)}`;
  if (!title) return scholar;
  const deadline = Date.now() + 7000;
  const left = () => Math.max(0, deadline - Date.now());
  const within = <T,>(p: Promise<T>, ms = left()) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
  const good = (l: PaperLookup | null) => (l?.found && l.title && sameTitle(l.title, title) ? (l.url ?? l.pdfUrl) : null);
  // Ask arXiv and Semantic Scholar at the same time; prefer arXiv (free full text) when it answers quickly.
  const fromArxiv = arxiv({ title }, true)
    .then(good)
    .catch(() => null)
    .then((u) => u ?? arxivByWords(title).then(good).catch(() => null));
  const fromS2 = semanticScholar({ title }).then(good).catch(() => null);
  const quick = await within(fromArxiv, Math.min(4000, left()));
  if (quick) return quick;
  const either = await within(
    new Promise<string | null>((resolve) => {
      let pending = 2;
      const done = (u: string | null) => (u ? resolve(u) : --pending === 0 && resolve(null));
      void fromArxiv.then(done);
      void fromS2.then(done);
    }),
  );
  if (either) return either;
  return scholar;
}
