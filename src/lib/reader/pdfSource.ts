import "server-only";
import { semanticScholar } from "./lookup";
import { arxivIdOf, sameTitle } from "./paperTitle";
import type { PaperMeta } from "./types";

export const MAX_PDF_BYTES = 150 * 1024 * 1024;

export async function downloadPdf(pdfUrl: string): Promise<{ pdf: Buffer; fileName: string }> {
  const res = await fetch(pdfUrl, { redirect: "follow", headers: { "user-agent": "Eclipse/1.0" } }).catch(() => {
    throw new Error(`PDF를 내려받지 못했어요 (${new URL(pdfUrl).host}에 연결 실패). 브라우저에서 받아 끌어다 놓아 주세요.`);
  });
  if (!res.ok) throw new Error(`PDF를 내려받지 못했어요 (${res.status})`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_PDF_BYTES) throw new Error("150MB보다 큰 파일이에요");
  const pdf = Buffer.from(await res.arrayBuffer());
  if (pdf.length > MAX_PDF_BYTES) throw new Error("150MB보다 큰 파일이에요");
  const fileName = decodeURIComponent(new URL(pdfUrl).pathname.split("/").pop() || "paper").replace(/(\.pdf)?$/i, ".pdf");
  return { pdf, fileName };
}

/** An open PDF of a paper Eclipse only has the details of: arXiv, else what Semantic Scholar knows. */
export async function findOpenPdf(paper: PaperMeta): Promise<string> {
  const arxiv = arxivIdOf(paper.source);
  if (arxiv) return `https://arxiv.org/pdf/${arxiv}`;
  const l = await semanticScholar({ doi: paper.doi, title: paper.title }).catch(() => {
    throw new Error("논문 정보를 찾는 서비스가 잠시 바빠요. 조금 뒤 다시 시도해 주세요.");
  });
  if (l?.title && sameTitle(l.title, paper.title)) {
    if (l.arxivId) return `https://arxiv.org/pdf/${l.arxivId}`;
    if (l.pdfUrl) return l.pdfUrl;
  }
  throw new Error("공개된 PDF를 찾지 못했어요. PDF 파일이 있다면 직접 붙여 주세요.");
}
