import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { lookupPaper, semanticScholar } from "@/lib/reader/lookup";
import { arxivIdOf, isFixedTitle, isPlaceholderTitle } from "@/lib/reader/paperTitle";
import { cleanDoi } from "@/lib/reader/bibtex";
import { downloadPdf, MAX_PDF_BYTES } from "@/lib/reader/pdfSource";
import { addPaper, attachPdf, findByDetails, findBySource, findDuplicate, listPapers, updatePaper } from "@/lib/reader/storage";
import type { PaperMeta } from "@/lib/reader/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  const papers = await listPapers();
  // arXiv papers still named after their file ("1706.03762"): look up real titles in the background.
  const unnamed = papers.filter((p) => !isFixedTitle(p.titleSource) && arxivIdOf(p.source, p.fileName) && isPlaceholderTitle(p.title, p.fileName));
  if (unnamed.length && !naming) {
    naming = (async () => {
      for (const p of unnamed.slice(0, 10)) await nameFromArxiv(p);
    })().finally(() => (naming = null));
  }
  return Response.json(papers);
}

let naming: Promise<void> | null = null;

/**
 * Add a paper: multipart form with `file`, or JSON `{ url }` (arXiv abs/pdf links, direct PDF links, or a DOI).
 * A paper that is already in the library comes back with `duplicate: true` instead of being added twice;
 * one that was there without its PDF gets it.
 */
export async function POST(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  try {
    const type = request.headers.get("content-type") ?? "";
    if (type.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new Error("no file");
      if (file.size > MAX_PDF_BYTES) throw new Error("file is larger than 150 MB");
      // `source` is sent by the Chrome extension: the page the PDF came from.
      const source = typeof form.get("source") === "string" ? String(form.get("source")).slice(0, 2000) : null;
      const existing = source ? await findBySource(source) : null;
      if (existing && !existing.noPdf) return Response.json({ ...existing, duplicate: true }, { status: 200 });
      const bytes = Buffer.from(await file.arrayBuffer());
      const dup = existing ?? (await findDuplicate(bytes, file.name || "paper.pdf", source));
      if (dup?.noPdf) return Response.json(await attachPdf(dup.id, bytes, file.name || "paper.pdf"), { status: 201 });
      if (dup) return Response.json({ ...dup, duplicate: true }, { status: 200 });
      const meta = await addPaper(bytes, file.name || "paper.pdf", source);
      return Response.json(await nameFromArxiv(meta), { status: 201 });
    }
    const { url } = (await request.json()) as { url?: string };
    const input = (url ?? "").trim();
    // A DOI ("10.1145/…", "doi:10.…", "https://doi.org/10.…"): find its open-access PDF.
    const doiMatch = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(input);
    const doi = doiMatch ? cleanDoi(doiMatch[1]) : null;
    let pdfUrl: string;
    let source = input;
    if (doi) {
      source = `https://doi.org/${doi}`;
      const known = (await findBySource(source)) ?? (await findByDetails({ doi }));
      if (known && !known.noPdf) return Response.json({ ...known, duplicate: true }, { status: 200 });
      const l = await semanticScholar({ doi }).catch(() => {
        throw new Error("논문 정보를 찾는 서비스가 잠시 바빠요. 조금 뒤 다시 시도해 주세요.");
      });
      if (!l?.pdfUrl) throw new Error("이 DOI 논문은 공개된 PDF를 찾지 못했어요. 출판사 사이트에서 PDF를 받아 끌어다 놓아 주세요.");
      pdfUrl = l.pdfUrl;
    } else pdfUrl = normalizePdfUrl(input);
    const existing = (await findBySource(input)) ?? (await findBySource(pdfUrl));
    if (existing && !existing.noPdf) return Response.json({ ...existing, duplicate: true }, { status: 200 });
    const { pdf: buf, fileName: name } = await downloadPdf(pdfUrl);
    const dup = existing ?? (await findDuplicate(buf, name, source)) ?? (doi ? await findByDetails({ doi }) : null);
    if (dup?.noPdf) return Response.json(await attachPdf(dup.id, buf, name), { status: 201 });
    if (dup) return Response.json({ ...dup, duplicate: true }, { status: 200 });
    let meta = await addPaper(buf, name, source);
    if (doi) meta = (await updatePaper(meta.id, { doi })) ?? meta;
    return Response.json(await nameFromArxiv(meta), { status: 201 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}

function normalizePdfUrl(raw: string): string {
  const s = raw.trim();
  const arxivId = /^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(s);
  if (arxivId) return `https://arxiv.org/pdf/${arxivId[1]}`;
  const u = new URL(s);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only http(s) URLs are supported");
  if (/(^|\.)arxiv\.org$/.test(u.hostname)) {
    const m = /\/(?:abs|pdf|html)\/([^/?#]+?)(?:\.pdf)?$/.exec(u.pathname);
    if (m) return `https://arxiv.org/pdf/${m[1]}`;
  }
  return u.toString();
}

/** arXiv papers arrive named like "1608.07187v4": give them their real title, authors and year right away. */
async function nameFromArxiv(meta: PaperMeta): Promise<PaperMeta> {
  const arxiv = arxivIdOf(meta.source, meta.fileName);
  if (!arxiv || !isPlaceholderTitle(meta.title, meta.fileName)) return meta;
  try {
    const l = await lookupPaper({ arxivId: arxiv });
    if (!l.found || !l.title) return meta;
    const names = l.authors;
    const authors = names.length > 3 ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}명` : names.join(", ");
    const citations = l.citationCount != null ? { citations: l.citationCount, citationsAt: new Date().toISOString() } : {};
    return (await updatePaper(meta.id, { title: l.title, titleSource: "lookup", authors, year: l.year, ...citations })) ?? meta;
  } catch {
    return meta; // offline: the reader fixes the title when the paper is opened
  }
}
