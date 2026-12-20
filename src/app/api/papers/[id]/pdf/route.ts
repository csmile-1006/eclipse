import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { downloadPdf, findOpenPdf, MAX_PDF_BYTES } from "@/lib/reader/pdfSource";
import { assertId, attachPdf, getPaper, readPdf } from "@/lib/reader/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/pdf">) {
  const denied = assertLocal(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    assertId(id);
    const pdf = await readPdf(id);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-length": String(pdf.length),
        "cache-control": "private, max-age=3600",
      },
    });
  } catch {
    return Response.json({ error: "not found" }, { status: 404 });
  }
}

/** Gives a paper without a PDF its file: multipart form with `file`, or no file to look for an open copy online. */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/pdf">) {
  const denied = assertLocal(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  try {
    const paper = await getPaper(id);
    if (!paper) return Response.json({ error: "not found" }, { status: 404 });
    if (!paper.noPdf) throw new Error("이미 PDF가 있는 논문이에요.");
    if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const file = (await request.formData()).get("file");
      if (!(file instanceof File)) throw new Error("no file");
      if (file.size > MAX_PDF_BYTES) throw new Error("150MB보다 큰 파일이에요");
      return Response.json(await attachPdf(id, Buffer.from(await file.arrayBuffer()), file.name || "paper.pdf"));
    }
    const { pdf, fileName } = await downloadPdf(await findOpenPdf(paper));
    return Response.json(await attachPdf(id, pdf, fileName));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
