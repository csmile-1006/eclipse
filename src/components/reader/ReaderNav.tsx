"use client";

import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  Globe,
  Library,
  ListTree,
  Loader2,
  Moon,
  PanelLeftClose,
  Star,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { cn } from "@/lib/utils";
import type { PaperLookup, PaperMeta } from "@/lib/reader/types";
import { api } from "./client-api";
import { EclipseMark } from "./EclipseLogo";
import { LeftSidebar } from "./LeftSidebar";
import { useSettings } from "./settings";

/** "방금", "5분 전", "3일 전" … */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "방금";
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}일 전`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))}개월 전`;
  return `${Math.floor(s / (86400 * 365))}년 전`;
}

const leaf = (f: string) => f.slice(f.lastIndexOf("/") + 1);
const parentOf = (f: string) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : null);
const lastSeen = (p: PaperMeta) => p.lastOpenedAt ?? p.addedAt;

/**
 * Reader's left panel: library shortcuts, related papers, recent papers and folders —
 * plus the paper's table of contents and thumbnails.
 */
export function ReaderNav({
  paperId,
  pdf,
  page,
  onJump,
  onClose,
  onOpenRelated,
  saved: savedNow,
  onSave,
}: {
  paperId: string;
  pdf: PDFDocumentProxy | null;
  page: number;
  onJump: (p: number) => void;
  onClose: () => void;
  onOpenRelated: () => void;
  /** This paper is saved to the library (starred). */
  saved: boolean;
  /** Opens the "라이브러리에 추가" dialog. */
  onSave: () => void;
}) {
  const router = useRouter();
  const { settings, update } = useSettings();
  const [view, setView] = useState<"nav" | "toc">("nav");
  const [list, setList] = useState<"recent" | "folders" | "saved">("recent");
  const [papers, setPapers] = useState<PaperMeta[] | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null | undefined>(undefined); // undefined = folder list root
  const [related, setRelated] = useState<{ top: PaperLookup; more: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void api.listPapers().then((ps) => setPapers(ps.filter((p) => !p.noPdf))).catch(() => setPapers([]));
    void api.folders().then(setFolders).catch(() => undefined);
    fetch(`/api/papers/${paperId}/related`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ recommended: PaperLookup[]; citing: PaperLookup[] }>) : null))
      .then((d) => {
        const all = d ? [...d.recommended, ...d.citing] : [];
        if (all[0]) setRelated({ top: all[0], more: all.length - 1 });
      })
      .catch(() => undefined);
  }, [paperId]);

  const upload = async (files: FileList) => {
    const f = Array.from(files).find((x) => x.type === "application/pdf" || x.name.toLowerCase().endsWith(".pdf"));
    if (!f) return;
    setUploading(true);
    try {
      const meta = await api.uploadPaper(f);
      router.push(`/paper/${meta.id}`);
    } finally {
      setUploading(false);
    }
  };

  if (view === "toc" && pdf) {
    return <LeftSidebar pdf={pdf} page={page} onJump={onJump} onClose={() => setView("nav")} />;
  }

  const sorted = [...(papers ?? [])].sort((a, b) => lastSeen(b).localeCompare(lastSeen(a)));
  const saved = sorted.filter((p) => p.favorite);
  const inFolder = folder === undefined ? [] : sorted.filter((p) => (p.folder ?? null) === folder);
  const subfolders = folder === undefined ? folders.filter((f) => !f.includes("/")) : folder === null ? [] : folders.filter((f) => parentOf(f) === folder);

  const item = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-gray-800 hover:bg-gray-100";

  const paperRow = (p: PaperMeta) => (
    <Link
      key={p.id}
      href={`/paper/${p.id}`}
      data-nav-paper={p.id}
      className={cn("flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-gray-100", p.id === paperId && "bg-gray-100")}
    >
      {p.source ? <Globe className="mt-0.5 size-4 shrink-0 text-gray-400" /> : <FileText className="mt-0.5 size-4 shrink-0 text-gray-400" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-gray-900">{p.title}</span>
        <span className="block truncate text-[11px] text-gray-400">
          {timeAgo(lastSeen(p))}
          {p.folder && list !== "folders" ? ` · ${leaf(p.folder)}` : ""}
        </span>
      </span>
      {p.favorite && <Star className="mt-1 size-3 shrink-0 fill-amber-400 text-amber-400" />}
    </Link>
  );

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-gray-200 bg-[#fbfbfc]" data-reader-nav>
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <EclipseMark className="size-6" />
        <span className="text-[15px] font-bold">Eclipse</span>
        <button type="button" aria-label="왼쪽 패널 닫기" onClick={onClose} className="ml-auto rounded-md p-1.5 text-gray-500 hover:bg-gray-100">
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      <div className="shrink-0 space-y-0.5 px-2">
        <Link href="/" className={item}>
          <Library className="size-4 text-gray-500" /> 라이브러리 열기
        </Link>
        <button type="button" className={item} onClick={onSave} data-nav-save>
          <Star className={cn("size-4", savedNow ? "fill-amber-400 text-amber-400" : "text-gray-500")} />
          {savedNow ? "라이브러리에 저장됨" : "라이브러리에 저장"}
        </button>
        <button type="button" className={item} disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Loader2 className="size-4 animate-spin text-gray-500" /> : <Upload className="size-4 text-gray-500" />} PDF 업로드
        </button>
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => e.target.files && void upload(e.target.files)} />
        <button type="button" className={item} disabled={!pdf} onClick={() => setView("toc")}>
          <ListTree className="size-4 text-gray-500" /> 목차·썸네일
        </button>
      </div>

      {related && (
        <div className="shrink-0 px-3 pt-4">
          <div className="mb-1.5 text-xs font-medium text-gray-400">관련 논문</div>
          <button type="button" onClick={onOpenRelated} className="block w-full rounded-xl border border-gray-200 bg-white p-3 text-left shadow-sm hover:border-gray-300">
            <span className="text-[11px] text-violet-700">대표 추천</span>
            <span className="mt-0.5 line-clamp-2 block text-[13px] font-semibold text-gray-900">{related.top.title}</span>
            {related.top.authors.length > 0 && (
              <span className="mt-0.5 block truncate text-[11px] text-gray-500">
                {related.top.authors.slice(0, 2).join(", ")}
                {related.top.year ? ` · ${related.top.year}` : ""}
              </span>
            )}
            {related.more > 0 && (
              <span className="mt-1.5 flex items-center text-[11px] text-gray-500">
                외 {related.more}편 <ChevronRight className="size-3" />
              </span>
            )}
          </button>
        </div>
      )}

      <div className="mt-4 shrink-0 px-3">
        <div className="mb-1.5 text-xs font-medium text-gray-400">내 자료</div>
        <div className="flex rounded-lg bg-gray-100 p-0.5 text-[13px]">
          {(
            [
              ["recent", "최근", Clock],
              ["saved", "저장됨", Star],
              ["folders", "폴더", Folder],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setList(k);
                setFolder(undefined);
              }}
              className={cn(
                "flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5",
                list === k ? "bg-white font-semibold shadow-sm" : "text-gray-500 hover:text-gray-800",
              )}
            >
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {papers === null ? (
          <p className="flex items-center gap-2 px-2.5 py-2 text-xs text-gray-400">
            <Loader2 className="size-3.5 animate-spin" /> 불러오는 중…
          </p>
        ) : list === "saved" ? (
          saved.length ? saved.map(paperRow) : <p className="px-2.5 py-2 text-xs leading-5 text-gray-400">제목 옆 ☆를 누르면 여기에 저장돼요.</p>
        ) : list === "recent" ? (
          sorted.map(paperRow)
        ) : (
          <>
            {folder !== undefined && (
              <button type="button" onClick={() => setFolder(folder ? (parentOf(folder) ?? undefined) : undefined)} className="mb-1 flex w-full items-center gap-1 rounded-lg px-2 py-1.5 text-[13px] font-semibold text-gray-800 hover:bg-gray-100">
                <ChevronLeft className="size-4 text-gray-400" />
                <span className="truncate">{folder === null ? "라이브러리" : leaf(folder)}</span>
              </button>
            )}
            {folder === undefined && (
              <button type="button" onClick={() => setFolder(null)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-gray-800 hover:bg-gray-100">
                <BookOpen className="size-4 text-gray-500" /> 라이브러리
                <span className="ml-auto text-xs text-gray-400">{sorted.filter((p) => !p.folder).length}</span>
                <ChevronRight className="size-3.5 text-gray-400" />
              </button>
            )}
            {subfolders.map((f) => (
              <button
                key={f}
                type="button"
                data-nav-folder={f}
                onClick={() => setFolder(f)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-gray-800 hover:bg-gray-100"
              >
                <Folder className="size-4 fill-gray-700 text-gray-700" />
                <span className="min-w-0 flex-1 truncate text-left">{leaf(f)}</span>
                <span className="text-xs text-gray-400">{sorted.filter((p) => p.folder === f || p.folder?.startsWith(`${f}/`)).length}</span>
                <ChevronRight className="size-3.5 text-gray-400" />
              </button>
            ))}
            {folder !== undefined && inFolder.map(paperRow)}
            {folder !== undefined && inFolder.length === 0 && subfolders.length === 0 && (
              <p className="px-2.5 py-2 text-xs text-gray-400">비어 있어요.</p>
            )}
            {folder === undefined && folders.length === 0 && (
              <p className="px-2.5 py-2 text-xs leading-5 text-gray-400">라이브러리에서 폴더를 만들거나, 제목 옆 폴더 버튼으로 이 논문을 보관해 보세요.</p>
            )}
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2.5 border-t border-gray-200 px-4 py-3 text-[13px] text-gray-700">
        <Moon className="size-4 text-gray-500" /> 다크 모드
        <button
          type="button"
          role="switch"
          aria-checked={settings.theme === "dark"}
          aria-label="다크 모드"
          onClick={() => update({ theme: settings.theme === "dark" ? "light" : "dark" })}
          className={cn("relative ml-auto h-5 w-9 rounded-full transition", settings.theme === "dark" ? "bg-violet-600" : "bg-gray-300")}
        >
          <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", settings.theme === "dark" ? "left-[18px]" : "left-0.5")} />
        </button>
      </div>
    </aside>
  );
}
