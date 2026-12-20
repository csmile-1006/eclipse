import { arxivIdOf } from "./paperTitle";

/** The arXiv ID a link leads to: arXiv itself, alphaXiv, ar5iv, Hugging Face papers or an arXiv DOI. */
export function arxivOfLink(link: string): string | null {
  if (!URL.canParse(link)) return null;
  const u = new URL(link);
  const onArxiv = /(^|\.)(arxiv|alphaxiv|ar5iv)\.org$/.test(u.hostname);
  const elsewhere = (/^(huggingface|hf)\.co$/.test(u.hostname) && u.pathname.startsWith("/papers/")) || (/(^|\.)doi\.org$/.test(u.hostname) && /^\/10\.48550\/arxiv\./i.test(u.pathname));
  if (!onArxiv && !elsewhere) return null;
  const id = arxivIdOf(u.pathname.replace(/^.*\/(?:arxiv\.)?(?=\d{4}\.\d)/i, ""));
  return id && /^\d{2}(0[1-9]|1[0-2])\./.test(id) ? id : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", middot: "·" };
/** The text of a piece of HTML. */
export const plainText = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
      if (name) return ENTITIES[name] ?? all;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });

const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? plainText(m[1] ?? m[2] ?? m[3]).trim() : null;
};

/** What the button for the page's own paper says: "Paper", "[PDF]", "Read the paper →", "arXiv:2303.04137v4 [cs.RO]". */
const OWN_PAPER = /^(?:(?:read|view|download|get|see)\s+)?(?:(?:the|our|full)\s+)*(?:technical |tech |research |conference |journal )?(?:paper|pdf|arxiv|preprint|manuscript|report|논문)(?![a-z])/i;
const OTHER_FILE = /suppl|appendix|slides|poster|bibtex|video|talk/i;

export interface PaperOnPage {
  title: string | null;
  arxiv: string | null;
  pdf: string | null;
}

/**
 * The paper a project page or blog post is about. Such pages also link to the papers they cite, so only a link
 * labelled as the paper counts, and only when there is one: a list of publications gives nothing.
 */
export function paperOnPage(html: string, pageUrl: string): PaperOnPage | null {
  const source = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ");
  const meta = new Map([...source.matchAll(/<meta\s[^>]*>/gi)].map(([tag]) => [(attribute(tag, "name") ?? attribute(tag, "property") ?? "").toLowerCase(), attribute(tag, "content")]));
  const base = attribute(/<base\s[^>]*>/i.exec(source)?.[0] ?? "", "href");
  const absolute = (href: string) => {
    const root = base && URL.canParse(base, pageUrl) ? new URL(base, pageUrl).href : pageUrl;
    return URL.canParse(href, root) ? new URL(href, root) : null;
  };
  const arxiv = new Set<string>();
  const pdfs = new Map<string, string>();
  for (const [, tag, inner] of source.matchAll(/<a(\s[^>]*)>([\s\S]*?)<\/a>/gi)) {
    const label = (plainText(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() || attribute(tag, "aria-label") || attribute(tag, "title") || "").replace(/^[^\p{L}]+/u, "");
    if (label.length > 45 || !OWN_PAPER.test(label) || OTHER_FILE.test(label)) continue;
    const url = absolute(attribute(tag, "href") ?? "");
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    const id = arxivOfLink(url.href);
    if (id) arxiv.add(id);
    else if (url.hostname === "openreview.net" && url.searchParams.get("id")) pdfs.set(url.searchParams.get("id")!, `https://openreview.net/pdf?id=${encodeURIComponent(url.searchParams.get("id")!)}`);
    else if (/\.pdf$/i.test(url.pathname)) pdfs.set(url.origin + url.pathname, url.href.replace(/#.*$/, ""));
  }
  const title = (meta.get("citation_title") || meta.get("og:title") || plainText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? "")).replace(/\s+/g, " ").trim() || null;
  const declared = meta.get("citation_pdf_url");
  const own = declared ? (absolute(declared)?.href ?? null) : null;
  if (arxiv.size === 1) return { title, arxiv: [...arxiv][0], pdf: null };
  if (own) return { title, arxiv: arxivOfLink(own), pdf: own };
  if (arxiv.size === 0 && pdfs.size === 1) return { title, arxiv: null, pdf: [...pdfs.values()][0] };
  return null;
}
