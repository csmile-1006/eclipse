"use client";

import { Check, ChevronDown, Copy, Download, Info, Link2, Loader2, Printer, Quote, Share } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { cn } from "@/lib/utils";
import type { PaperLookup, PaperMeta } from "@/lib/reader/types";
import { api } from "./client-api";
import { BibtexDialog, bibNote as describeBib } from "./BibtexDialog";
import { buildPdf, printBytes, saveBytes } from "./exportPdf";

const arxivOf = (p: PaperMeta) => /(\d{4}\.\d{4,5})/.exec(p.source ?? "")?.[1] ?? /(\d{4}\.\d{4,5})/.exec(p.fileName)?.[1] ?? null;

function bibtex(p: PaperMeta, l: PaperLookup | null): string {
  const authors = l?.authors.length ? l.authors : (p.authors ?? "").split(/[;,]\s*/).filter((a) => a && !/외/.test(a));
  const year = l?.year ?? p.year ?? "";
  const title = l?.title ?? p.title;
  const last = (authors[0] ?? "paper").split(" ").pop()!.toLowerCase().replace(/[^a-z]/g, "");
  const word = (title.match(/[A-Za-z]{4,}/)?.[0] ?? "paper").toLowerCase();
  const arxiv = l?.arxivId ?? arxivOf(p);
  const fields = [
    `  title = {${title}}`,
    authors.length ? `  author = {${authors.join(" and ")}}` : "",
    year ? `  year = {${year}}` : "",
    arxiv ? `  eprint = {${arxiv}},\n  archivePrefix = {arXiv}` : l?.venue ? `  journal = {${l.venue}}` : "",
    l?.url || p.source ? `  url = {${l?.url ?? p.source}}` : "",
  ].filter(Boolean);
  return `@${arxiv ? "misc" : "article"}{${last}${year}${word},\n${fields.join(",\n")}\n}`;
}

function apa(p: PaperMeta, l: PaperLookup | null): string {
  const authors = l?.authors.length ? l.authors : (p.authors ?? "").split(/[;,]\s*/).filter((a) => a && !/외/.test(a));
  const fmt = (name: string) => {
    const parts = name.split(" ");
    const lastName = parts.pop() ?? name;
    return `${lastName}, ${parts.map((x) => `${x[0]}.`).join(" ")}`.trim().replace(/,$/, "");
  };
  const list = authors.map(fmt);
  const who = list.length > 1 ? `${list.slice(0, -1).join(", ")}, & ${list[list.length - 1]}` : (list[0] ?? "");
  const year = l?.year ?? p.year ?? "n.d.";
  const venue = l?.venue ? ` ${l.venue}.` : arxivOf(p) ? " arXiv." : "";
  const url = l?.url ?? p.source ?? "";
  return `${who ? `${who} ` : ""}(${year}). ${l?.title ?? p.title}.${venue}${url ? ` ${url}` : ""}`.trim();
}

const fmtBytes = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);

/** Share / export menu: link, file info, citation, download and print (optionally with translated pages). */
export function ShareMenu({
  paper,
  pdf,
  translations,
  numPages,
}: {
  paper: PaperMeta;
  pdf: PDFDocumentProxy | null;
  translations: Record<string, string>;
  numPages: number;
}) {
  const [open, setOpen] = useState(false);
  const [withTr, setWithTr] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [info, setInfo] = useState(false);
  const [size, setSize] = useState<number | null>(null);
  const [citeBusy, setCiteBusy] = useState<"bibtex" | "apa" | null>(null);
  const [lookup, setLookup] = useState<PaperLookup | null>(null);
  const [bibNote, setBibNote] = useState<string | null>(null);
  const [bibOpen, setBibOpen] = useState(false);
  const [work, setWork] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const link = typeof window === "undefined" ? "" : `${window.location.origin}/paper/${paper.id}`;
  const translatedCount = Object.keys(translations).filter((k) => Number(k) <= numPages && translations[k]).length;

  const copy = (key: string, text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied(null), 1200);
    });

  const openInfo = () => {
    setInfo((v) => !v);
    if (size === null && pdf)
      void pdf
        .getDownloadInfo()
        .then((d) => setSize(d.length || null))
        .catch(() => undefined);
  };

  const citation = async (kind: "bibtex" | "apa") => {
    setCiteBusy(kind);
    if (kind === "bibtex") {
      // One consistent style (full venue names, fixed field sets, no url) from DOI / DBLP / arXiv / Semantic Scholar.
      const r = await api.bibtex(paper.id).catch(() => null);
      if (r?.bibtex) {
        setCiteBusy(null);
        setBibNote(describeBib(r));
        return copy(kind, r.bibtex);
      }
      setBibNote("BibTeX를 찾지 못해 논문 정보로 만들었어요. 라이브러리에 저장 → 문서 정보에서 DOI를 넣으면 정확해져요.");
    }
    let l = lookup;
    if (!l) {
      // Full author list and venue from Semantic Scholar / arXiv; falls back to what the library knows.
      const arxiv = arxivOf(paper);
      l = await api.lookup({ arxiv, title: arxiv ? null : paper.title }).catch(() => null);
      if (l && !l.found) l = null;
      setLookup(l);
    }
    setCiteBusy(null);
    copy(kind, kind === "bibtex" ? bibtex(paper, l) : apa(paper, l));
  };

  const run = async (mode: "download" | "print") => {
    if (!pdf) return;
    setError(null);
    setWork(withTr ? "번역 페이지 만드는 중…" : mode === "print" ? "인쇄 준비 중…" : "내려받는 중…");
    try {
      const { bytes } = await buildPdf(api.pdfUrl(paper.id), pdf, translations, withTr && translatedCount > 0, (d, t) =>
        setWork(`번역 페이지 만드는 중… ${d}/${t}`),
      );
      const base = paper.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || "paper";
      if (mode === "download") saveBytes(bytes, `${base}${withTr && translatedCount ? " (번역 포함)" : ""}.pdf`);
      else printBytes(bytes);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWork(null);
    }
  };

  return (
    <div className="tight-7 relative" ref={ref}>
      {bibOpen && <BibtexDialog paper={paper} onClose={() => setBibOpen(false)} />}
      <button
        type="button"
        title="공유·내보내기"
        aria-label="공유·내보내기"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn("rounded-lg border border-gray-200 p-1.5 text-gray-600 hover:bg-gray-100", open && "bg-gray-100")}
      >
        <Share className="size-4" />
      </button>
      {open && (
        <div data-share-menu className="absolute top-full right-0 z-50 mt-2 w-80 rounded-2xl border border-gray-200 bg-white p-3 text-[13px] text-gray-800 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.3)]">
          <div className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2">
            <Link2 className="size-4 shrink-0 text-gray-400" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-500" title={link}>
              {link}
            </span>
            <button type="button" aria-label="링크 복사" onClick={() => copy("link", link)} className="rounded-md border border-gray-200 p-1 hover:bg-gray-50">
              {copied === "link" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            </button>
          </div>
          <p className="mt-1 px-1 text-[11px] text-gray-400">이 컴퓨터에서 Eclipse가 켜져 있을 때 열리는 주소예요.</p>

          <div className="mt-2.5 space-y-1.5">
            <button type="button" onClick={openInfo} className="flex w-full items-center justify-center gap-2 rounded-xl border border-gray-200 py-2.5 hover:bg-gray-50" aria-expanded={info}>
              <Info className="size-4" /> 파일 정보
              <ChevronDown className={cn("size-3.5 text-gray-400 transition", info && "rotate-180")} />
            </button>
            {info && (
              <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 rounded-xl bg-gray-50 px-3 py-2.5 text-xs" data-file-info>
                <dt className="text-gray-500">제목</dt>
                <dd className="break-words">{paper.title}</dd>
                {paper.authors && (
                  <>
                    <dt className="text-gray-500">저자</dt>
                    <dd>{paper.authors}</dd>
                  </>
                )}
                {paper.year && (
                  <>
                    <dt className="text-gray-500">연도</dt>
                    <dd>{paper.year}</dd>
                  </>
                )}
                {paper.doi && (
                  <>
                    <dt className="text-gray-500">DOI</dt>
                    <dd className="break-all">
                      <a href={`https://doi.org/${paper.doi}`} target="_blank" rel="noreferrer" className="text-violet-700 hover:underline">
                        {paper.doi}
                      </a>
                    </dd>
                  </>
                )}
                <dt className="text-gray-500">파일</dt>
                <dd className="break-all">{paper.fileName}</dd>
                <dt className="text-gray-500">페이지</dt>
                <dd>
                  {numPages}쪽 · 번역 {translatedCount}쪽
                </dd>
                <dt className="text-gray-500">크기</dt>
                <dd>{size ? fmtBytes(size) : "—"}</dd>
                <dt className="text-gray-500">추가한 날</dt>
                <dd>{new Date(paper.addedAt).toLocaleString()}</dd>
                {paper.source && (
                  <>
                    <dt className="text-gray-500">출처</dt>
                    <dd className="break-all">
                      <a href={paper.source} target="_blank" rel="noreferrer" className="text-violet-700 hover:underline">
                        {paper.source}
                      </a>
                    </dd>
                  </>
                )}
                <dt className="text-gray-500">저장 위치</dt>
                <dd className="font-mono break-all">~/Eclipse/{paper.id}/</dd>
              </dl>
            )}
            <div className="flex gap-1.5">
              {(["bibtex", "apa"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => void citation(k)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-gray-200 py-2.5 hover:bg-gray-50"
                >
                  {citeBusy === k ? <Loader2 className="size-3.5 animate-spin" /> : copied === k ? <Check className="size-4" /> : <Quote className="size-4" />}
                  {k === "bibtex" ? "BibTeX 복사" : "APA 인용 복사"}
                </button>
              ))}
            </div>
            {bibNote && <p data-bib-note className="px-1 text-[11px] leading-4 text-gray-500">{bibNote}</p>}
            <button type="button" onClick={() => setBibOpen(true)} className="w-full px-1 text-left text-[11px] text-violet-700 hover:underline">
              BibTeX 보기·편집 →
            </button>
          </div>

          <div className="mt-3 border-t border-gray-100 pt-3">
            <div className="flex items-center">
              <span className="font-medium">페이지 번역 포함</span>
              <button
                type="button"
                role="switch"
                aria-checked={withTr}
                aria-label="페이지 번역 포함"
                onClick={() => setWithTr((v) => !v)}
                className={cn("relative ml-auto h-5 w-9 rounded-full transition", withTr ? "bg-violet-600" : "bg-gray-300")}
              >
                <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", withTr ? "left-[18px]" : "left-0.5")} />
              </button>
            </div>
            {withTr && (
              <p className="mt-1 text-[11px] leading-4 text-gray-500">
                {translatedCount
                  ? `번역된 ${translatedCount}/${numPages}쪽이 각 원문 페이지 바로 뒤에 들어가요.`
                  : "아직 번역한 페이지가 없어요. 페이지 번역을 먼저 해 주세요."}
              </p>
            )}
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                disabled={!!work || !pdf}
                onClick={() => void run("download")}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gray-900 py-2.5 font-semibold text-white hover:bg-black disabled:opacity-50"
              >
                <Download className="size-4" /> 다운로드
              </button>
              <button
                type="button"
                disabled={!!work || !pdf}
                onClick={() => void run("print")}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 py-2.5 font-medium hover:bg-gray-100 disabled:opacity-50"
              >
                <Printer className="size-4" /> 인쇄
              </button>
            </div>
            {work && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-gray-500">
                <Loader2 className="size-3.5 animate-spin" /> {work}
              </p>
            )}
            {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
