import "server-only";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { semanticScholar } from "./lookup";
import { arxivIdOf, sameTitle } from "./paperTitle";
import type { PaperMeta } from "./types";

export const MAX_PDF_BYTES = 150 * 1024 * 1024;

const INTERNAL = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const)
  INTERNAL.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) INTERNAL.addSubnet(net, bits, "ipv6");

/** Links found in someone else's post or page must not make this computer open addresses inside your own network. */
async function assertPublic(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const at = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!/^https?:$/.test(url.protocol) || at.some((a) => INTERNAL.check(a.address, a.family === 6 ? "ipv6" : "ipv4"))) throw new Error("내부 네트워크 주소라서 열지 않았어요.");
}

/** The answer, and the address it came from after redirects. */
async function open(url: string, found: boolean): Promise<{ res: Response; at: string }> {
  const headers = { "user-agent": "Eclipse/1.0" };
  if (!found) {
    const res = await fetch(url, { redirect: "follow", headers });
    return { res, at: res.url || url };
  }
  let at = new URL(url);
  for (let hop = 0; hop < 8; hop++) {
    await assertPublic(at);
    const res = await fetch(at, { redirect: "manual", headers, signal: AbortSignal.timeout(60_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) return { res, at: at.href };
    at = new URL(next, at);
  }
  throw new Error("too many redirects");
}

export interface Download {
  bytes: Buffer;
  /** Address after redirects. */
  url: string;
  isPdf: boolean;
  isPage: boolean;
}

/** `found`: the address comes from a post or web page, not from the reader. */
export async function download(url: string, { found = false } = {}): Promise<Download> {
  const { res, at } = await open(url, found).catch((e: Error) => {
    if (e.message.startsWith("내부")) throw e;
    throw new Error(`PDF를 내려받지 못했어요 (${new URL(url).host}에 연결 실패). 브라우저에서 받아 끌어다 놓아 주세요.`);
  });
  if (!res.ok) throw Object.assign(new Error(`PDF를 내려받지 못했어요 (${res.status})`), { status: res.status });
  if (Number(res.headers.get("content-length") ?? 0) > MAX_PDF_BYTES) throw new Error("150MB보다 큰 파일이에요");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_PDF_BYTES) throw new Error("150MB보다 큰 파일이에요");
  return {
    bytes,
    url: at,
    isPdf: bytes.subarray(0, 5).toString("latin1") === "%PDF-",
    isPage: /html/i.test(res.headers.get("content-type") ?? ""),
  };
}

export function pdfNameOf(url: string): string {
  const last = new URL(url).pathname.split("/").pop() || "paper";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    /* a stray % in the address: keep it as it is */
  }
  return name.replace(/(\.pdf)?$/i, ".pdf");
}

export async function downloadPdf(pdfUrl: string): Promise<{ pdf: Buffer; fileName: string }> {
  return { pdf: (await download(pdfUrl)).bytes, fileName: pdfNameOf(pdfUrl) };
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
