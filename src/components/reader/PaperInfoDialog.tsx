"use client";

import { Download, ExternalLink, Loader2, Upload, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PaperMeta, ZoteroRecord } from "@/lib/reader/types";
import { api } from "./client-api";

const TYPES: Record<string, string> = {
  journalArticle: "저널 논문",
  conferencePaper: "학회 논문",
  preprint: "프리프린트",
  webpage: "웹 페이지",
  document: "문서",
  thesis: "학위 논문",
  report: "보고서",
  book: "책",
  bookSection: "책의 장",
  attachment: "PDF 파일",
};

const FIELDS: Record<string, string> = {
  date: "날짜",
  publicationTitle: "저널",
  proceedingsTitle: "학회 논문집",
  conferenceName: "학회",
  journalAbbreviation: "저널 약어",
  volume: "권",
  issue: "호",
  pages: "쪽",
  publisher: "출판사",
  place: "장소",
  repository: "저장소",
  archiveID: "저장소 ID",
  DOI: "DOI",
  url: "URL",
  ISSN: "ISSN",
  ISBN: "ISBN",
  language: "언어",
  shortTitle: "짧은 제목",
  libraryCatalog: "출처",
  accessDate: "열어 본 날짜",
  rights: "라이선스",
  extra: "기타",
};
// Shown on their own, above the table.
const APART = new Set(["title", "abstractNote"]);

/** Everything known about a paper, incl. what came from Zotero; the way to add a PDF when there is none. */
export function PaperInfoDialog({ paper, onClose }: { paper: PaperMeta; onClose: () => void }) {
  const router = useRouter();
  const [records, setRecords] = useState<ZoteroRecord[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void api
      .getDoc<ZoteroRecord[]>(paper.id, "zotero")
      .then((r) => setRecords(r ?? []))
      .catch(() => setRecords([]));
  }, [paper.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const attach = async (file?: File) => {
    setBusy(file ? "PDF를 저장하는 중…" : "공개된 PDF를 찾는 중…");
    setError(null);
    try {
      await api.attachPdf(paper.id, file);
      router.push(`/paper/${paper.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const link = paper.doi ? `https://doi.org/${paper.doi}` : paper.source;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="문서 정보" data-paper-info className="flex max-h-[90vh] w-[720px] max-w-full flex-col rounded-2xl bg-white text-sm text-gray-800 shadow-2xl">
        <div className="flex items-start gap-3 px-6 pt-5 pb-3">
          <h2 className="min-w-0 flex-1 text-base leading-6 font-bold">{paper.title}</h2>
          <button type="button" aria-label="닫기" onClick={onClose} className="rounded-lg p-1 text-gray-400 hover:bg-gray-100">
            <X className="size-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
          {paper.noPdf && (
            <div className="rounded-xl bg-violet-50 p-4">
              <p className="leading-6">아직 PDF가 없는 논문이에요. PDF를 추가하면 바로 읽을 수 있어요.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={!!busy} onClick={() => void attach()} className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                  <Download className="size-4" /> 공개 PDF 찾아 받기
                </button>
                <button type="button" disabled={!!busy} onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 font-semibold hover:bg-gray-50 disabled:opacity-50">
                  <Upload className="size-4" /> PDF 파일 붙이기
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void attach(f);
                    e.target.value = "";
                  }}
                />
              </div>
              {busy && (
                <p className="mt-3 flex items-center gap-2 text-gray-600">
                  <Loader2 className="size-4 animate-spin" /> {busy}
                </p>
              )}
              {error && <p className="mt-3 text-red-600">{error}</p>}
            </div>
          )}
          {link && /^https?:/i.test(link) && (
            <a href={link} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1.5 text-violet-700 hover:underline">
              <ExternalLink className="size-3.5 shrink-0" /> <span className="truncate">{link}</span>
            </a>
          )}
          {records === null ? (
            <Loader2 className="size-4 animate-spin text-gray-400" />
          ) : records.length === 0 ? (
            <p className="text-gray-500">{[paper.authors, paper.year].filter(Boolean).join(" · ") || "저장된 서지정보가 없어요."}</p>
          ) : (
            records.map((r) => <Record key={r.key} r={r} />)
          )}
        </div>
      </div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold text-gray-500">{title}</h3>
      {children}
    </section>
  );
}

function Record({ r }: { r: ZoteroRecord }) {
  const known = Object.keys(FIELDS);
  const rank = (k: string) => (known.includes(k) ? known.indexOf(k) : known.length);
  const rows = Object.entries(r.fields)
    .filter(([k]) => !APART.has(k))
    .sort(([a], [b]) => rank(a) - rank(b));
  const people = (type: string) => r.creators.filter((c) => (type === "author") === (c.type === "author"));
  return (
    <div className="space-y-5">
      {people("author").length > 0 && (
        <Part title={`저자 ${people("author").length}명`}>
          <p className="leading-6">{people("author").map((c) => `${c.first} ${c.last}`.trim()).join(", ")}</p>
        </Part>
      )}
      {people("other").length > 0 && (
        <Part title="편집·기타">
          <p className="leading-6">{people("other").map((c) => `${c.first} ${c.last}`.trim()).join(", ")}</p>
        </Part>
      )}
      {r.fields.abstractNote && (
        <Part title="초록">
          <p className="leading-6 whitespace-pre-line">{r.fields.abstractNote}</p>
        </Part>
      )}
      {r.notes.length > 0 && (
        <Part title="노트">
          {r.notes.map((n) => (
            <p key={n.key} className="mb-1.5 rounded-lg bg-amber-50 px-3 py-2 leading-6 whitespace-pre-line text-amber-900">
              {n.text}
            </p>
          ))}
        </Part>
      )}
      <Part title="서지정보">
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 leading-5">
          <dt className="text-gray-500">종류</dt>
          <dd>{TYPES[r.type] ?? r.type}</dd>
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-gray-500">{FIELDS[k] ?? k}</dt>
              <dd className="min-w-0 break-words whitespace-pre-line">{v}</dd>
            </div>
          ))}
          {r.collections.length > 0 && (
            <>
              <dt className="text-gray-500">Zotero 컬렉션</dt>
              <dd>{r.collections.map((c) => c.split("/").join(" / ")).join(", ")}</dd>
            </>
          )}
          {r.tags.length > 0 && (
            <>
              <dt className="text-gray-500">Zotero 태그</dt>
              <dd>{r.tags.map((t) => t.name).join(", ")}</dd>
            </>
          )}
        </dl>
      </Part>
    </div>
  );
}
