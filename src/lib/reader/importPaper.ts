import "server-only";
import { cleanDoi } from "./bibtex";
import { lookupPaper, semanticScholar } from "./lookup";
import { paperOnPage, type PaperOnPage } from "./paperPage";
import { arxivIdOf, isPlaceholderTitle, sameTitle } from "./paperTitle";
import { download, pdfNameOf } from "./pdfSource";
import { addPaper, attachPdf, findByDetails, findBySource, findDuplicate, updatePaper } from "./storage";
import type { PaperMeta } from "./types";

export interface Imported {
  paper: PaperMeta;
  /** "filled": the paper was there without its PDF and now has it. */
  outcome: "added" | "filled" | "duplicate";
}

/**
 * Adds the paper behind an arXiv link or ID, a DOI (its open PDF), a direct PDF link or a project page that links
 * to its paper, unless it is already here. `found`: the link comes from a post or web page, not from the reader.
 */
export async function importFromUrl(input: string, { found = false } = {}): Promise<Imported> {
  // A DOI ("10.1145/…", "doi:10.…", "https://doi.org/10.…"): find its open-access PDF.
  const doiMatch = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(input);
  const doi = doiMatch ? cleanDoi(doiMatch[1]) : null;
  let pdfUrl: string;
  let source = input;
  if (doi) {
    source = `https://doi.org/${doi}`;
    const known = (await findBySource(source)) ?? (await findByDetails({ doi }));
    if (known && !known.noPdf) return { paper: known, outcome: "duplicate" };
    const l = await semanticScholar({ doi }).catch(() => {
      throw new Error("논문 정보를 찾는 서비스가 잠시 바빠요. 조금 뒤 다시 시도해 주세요.");
    });
    if (!l?.pdfUrl) throw new Error("이 DOI 논문은 공개된 PDF를 찾지 못했어요. 출판사 사이트에서 PDF를 받아 끌어다 놓아 주세요.");
    pdfUrl = l.pdfUrl;
  } else pdfUrl = normalizePdfUrl(input);
  const arxiv = isArxiv(new URL(pdfUrl)) ? arxivIdOf(pdfUrl) : null;
  const existing = (await findBySource(input)) ?? (await findBySource(pdfUrl)) ?? (arxiv ? await findByDetails({ arxiv }) : null);
  if (existing && !existing.noPdf) return { paper: existing, outcome: "duplicate" };
  const file = await download(pdfUrl, { found });
  if (!file.isPdf && file.isPage) {
    const onPage = paperOnPage(file.bytes.toString("utf8"), file.url);
    if (!onPage) throw new Error("이 웹페이지에서 논문을 찾지 못했어요. 논문 링크가 없거나 여러 개이거나, 로그인·보안 확인 페이지일 수 있어요. PDF를 내려받아 끌어다 놓아 주세요.");
    return onPage.arxiv ? importFromUrl(`https://arxiv.org/abs/${onPage.arxiv}`) : importFromPage(onPage, input);
  }
  const pdf = file.bytes;
  const fileName = pdfNameOf(arxiv ? pdfUrl : file.url);
  const dup = existing ?? (await findDuplicate(pdf, fileName, source)) ?? (doi ? await findByDetails({ doi }) : null);
  if (dup?.noPdf) return { paper: (await attachPdf(dup.id, pdf, fileName)) ?? dup, outcome: "filled" };
  if (dup) return { paper: dup, outcome: "duplicate" };
  let paper = await addPaper(pdf, fileName, source);
  if (doi) paper = (await updatePaper(paper.id, { doi })) ?? paper;
  return { paper: await nameFromArxiv(paper), outcome: "added" };
}

/** The PDF on a project page. The page stays its source, and gives it its title until the PDF is read. */
async function importFromPage(page: PaperOnPage, pageUrl: string): Promise<Imported> {
  const l = page.title ? await lookupPaper({ title: page.title }).catch(() => null) : null;
  const same = l?.found && l.title && page.title && sameTitle(l.title, page.title) ? l : null;
  const title = same?.title ?? page.title;
  const existing = title ? await findByDetails({ title, arxiv: same?.arxivId }) : null;
  if (existing && !existing.noPdf) return { paper: existing, outcome: "duplicate" };
  const { bytes: pdf, isPdf } = await download(page.pdf!, { found: true });
  if (!isPdf) throw new Error("홈페이지의 논문 링크가 PDF 파일이 아니에요. 브라우저에서 PDF를 받아 끌어다 놓아 주세요.");
  const fileName = pdfNameOf(page.pdf!);
  const dup = existing ?? (await findDuplicate(pdf, fileName, pageUrl));
  if (dup?.noPdf) return { paper: (await attachPdf(dup.id, pdf, fileName)) ?? dup, outcome: "filled" };
  if (dup) return { paper: dup, outcome: "duplicate" };
  const known = same ? { title: same.title!, titleSource: "lookup" as const, authors: shortAuthors(same.authors), year: same.year } : title ? { title } : {};
  return { paper: await addPaper(pdf, fileName, pageUrl, { known }), outcome: "added" };
}

const shortAuthors = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}명` : names.join(", "));

const isArxiv = (u: URL) => /(^|\.)arxiv\.org$/.test(u.hostname);

function normalizePdfUrl(raw: string): string {
  const s = raw.trim();
  const arxivId = /^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(s);
  if (arxivId) return `https://arxiv.org/pdf/${arxivId[1]}`;
  const u = new URL(s);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only http(s) URLs are supported");
  if (isArxiv(u)) {
    const m = /\/(?:abs|pdf|html)\/([^/?#]+?)(?:\.pdf)?$/.exec(u.pathname);
    if (m) return `https://arxiv.org/pdf/${m[1]}`;
  }
  return u.toString();
}

/** arXiv papers arrive named like "1608.07187v4": give them their real title, authors and year right away. */
export async function nameFromArxiv(meta: PaperMeta): Promise<PaperMeta> {
  const arxiv = arxivIdOf(meta.source, meta.fileName);
  if (!arxiv || !isPlaceholderTitle(meta.title, meta.fileName)) return meta;
  try {
    const l = await lookupPaper({ arxivId: arxiv });
    if (!l.found || !l.title) return meta;
    const authors = shortAuthors(l.authors);
    const citations = l.citationCount != null ? { citations: l.citationCount, citationsAt: new Date().toISOString() } : {};
    return (await updatePaper(meta.id, { title: l.title, titleSource: "lookup", authors, year: l.year, ...citations })) ?? meta;
  } catch {
    return meta; // offline: the reader fixes the title when the paper is opened
  }
}
