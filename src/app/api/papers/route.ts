import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { importFromUrl, nameFromArxiv } from "@/lib/reader/importPaper";
import { arxivIdOf, isFixedTitle, isPlaceholderTitle } from "@/lib/reader/paperTitle";
import { MAX_PDF_BYTES } from "@/lib/reader/pdfSource";
import { addPaper, attachPdf, findBySource, findDuplicate, listPapers } from "@/lib/reader/storage";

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
    const { paper, outcome } = await importFromUrl((url ?? "").trim());
    return outcome === "duplicate" ? Response.json({ ...paper, duplicate: true }, { status: 200 }) : Response.json(paper, { status: 201 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
