"use client";

import {
  ChevronRight,
  Clock,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Library as LibraryIcon,
  Link2,
  Loader2,
  MoreHorizontal,
  FileCode2,
  FileX2,
  Info,
  Quote,
  Pencil,
  Search,
  Star,
  StickyNote,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { timeAgo } from "./ReaderNav";
import { cn } from "@/lib/utils";
import type { PaperMeta } from "@/lib/reader/types";
import { api } from "./client-api";
import "./browserCompat";
import { EclipseLogo } from "./EclipseLogo";
import { BibtexDialog } from "./BibtexDialog";
import { ExportBibMenu } from "./ExportBibMenu";
import { PaperInfoDialog } from "./PaperInfoDialog";
import { ProviderControls } from "./ProviderControls";
import { SettingsProvider, themeProps, useSettings } from "./settings";
import { sendUnsaved } from "./useSharedList";
import { useXBookmarks, useZotero } from "./useSync";
import "./reader.css";

const PAPER_MIME = "application/x-eclipse-paper";

type View =
  | { kind: "all" }
  | { kind: "favorites" }
  | { kind: "recent" }
  | { kind: "nopdf" }
  | { kind: "folder"; path: string }
  | { kind: "tag"; tag: string };
interface TextHit {
  id: string;
  page: number;
  count: number;
  snippet: string;
}
const NO_HITS: Record<string, TextHit> = {};

type Sort = "recent" | "added" | "title" | "year" | "cited";

const inFolder = (f: string | null | undefined, root: string) =>
  !!f && (f === root || f.startsWith(`${root}/`));
const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;

export function LibraryApp() {
  return (
    <SettingsProvider>
      <Library />
    </SettingsProvider>
  );
}

function Library() {
  const router = useRouter();
  const { settings } = useSettings();
  const [papers, setPapers] = useState<PaperMeta[] | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [view, setView] = useState<View>({ kind: "all" });
  const [sort, setSort] = useState<Sort>("recent");
  const [query, setQuery] = useState("");
  const [textHits, setTextHits] = useState<Record<string, TextHit>>({});
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(() => {
    api
      .listPapers()
      .then(setPapers)
      .catch((e: Error) => setError(e.message));
    api
      .folders()
      .then(setFolders)
      .catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => void sendUnsaved(), []);

  const { status: zotero } = useZotero({
    auto: true,
    onProgress: refresh,
    onFinish: (s) => {
      if (s.added || s.updated) refresh();
      if (s.error) setError(`Zotero: ${s.error}`);
      else if (s.failed.length) setError(`Zotero에서 가져오지 못한 논문이 있어요: ${s.failed.slice(0, 3).join(", ")}${s.failed.length > 3 ? ` 외 ${s.failed.length - 3}편` : ""}`);
      if (s.added) setNotice(`Zotero에서 새 논문 ${s.added}편을 가져왔어요.${s.addedRecords ? ` 그중 ${s.addedRecords}편은 PDF 없이 서지정보만 있어요.` : ""}`);
    },
  });

  const { status: x } = useXBookmarks({
    auto: true,
    onProgress: refresh,
    onFinish: (s) => {
      if (s.added || s.filled) refresh();
      if (s.error) setError(`X 북마크: ${s.error}`);
      else if (s.failed.length) setError(`X 북마크에서 가져오지 못한 논문이 있어요: ${s.failed.slice(0, 3).join(", ")}${s.failed.length > 3 ? ` 외 ${s.failed.length - 3}편` : ""}`);
      const news = [s.added && `새 논문 ${s.added}편을 가져왔어요`, s.filled && `있던 논문 ${s.filled}편에 PDF를 채웠어요`].filter(Boolean);
      if (news.length) setNotice(`X 북마크에서 ${news.join(", ")}.`);
    },
  });

  // Citation counts arrive a few papers at a time (the free Semantic Scholar API is rate-limited).
  const hasPapers = (papers?.length ?? 0) > 0;
  useEffect(() => {
    if (!hasPapers) return;
    let stop = false;
    (async () => {
      let before = Infinity;
      for (let round = 0; round < 40 && !stop; round++) {
        const r = await api.citations().catch(() => null);
        if (!r || stop) return;
        setPapers((ps) =>
          ps?.map((p) =>
            p.id in r.counts && p.citations !== r.counts[p.id]
              ? { ...p, citations: r.counts[p.id], citationsAt: p.citationsAt ?? new Date().toISOString() }
              : p,
          ) ?? ps,
        );
        if (r.remaining === 0) return;
        // No progress means rate-limited: wait longer before asking again.
        await new Promise((res) => setTimeout(res, r.remaining < before ? 1500 : 20000));
        before = r.remaining;
      }
    })();
    return () => {
      stop = true;
    };
  }, [hasPapers]);

  const currentFolder = view.kind === "folder" ? view.path : null;

  const uploadFiles = async (
    files: FileList | File[],
    folder: string | null = currentFolder,
  ) => {
    const list = Array.from(files).filter(
      (f) =>
        f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    if (list.length === 0) return setError("PDF 파일만 추가할 수 있어요.");
    setError(null);
    const dups: string[] = [];
    for (const [i, f] of list.entries()) {
      setBusy(`업로드 중 ${i + 1}/${list.length}: ${f.name}`);
      try {
        const meta = await api.uploadPaper(f);
        if (meta.duplicate) dups.push(meta.title);
        else if (folder) await api.updatePaper(meta.id, { folder });
      } catch (e) {
        setError(`${f.name}: ${(e as Error).message}`);
      }
    }
    if (dups.length) setNotice(`이미 라이브러리에 있는 논문이라 다시 추가하지 않았어요: ${dups.join(", ")}`);
    setBusy(null);
    refresh();
  };

  const importUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy("PDF 내려받는 중…");
    setError(null);
    try {
      const meta = await api.importUrl(url.trim());
      if (meta.duplicate) {
        // Already saved: open the copy you have instead of adding it again.
        setUrl("");
        router.push(`/paper/${meta.id}`);
        return;
      }
      if (currentFolder && !meta.folder)
        await api.updatePaper(meta.id, { folder: currentFolder });
      setUrl("");
      router.push(`/paper/${meta.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const patchPaper = async (id: string, patch: Partial<PaperMeta>) => {
    setPapers(
      (ps) => ps?.map((p) => (p.id === id ? { ...p, ...patch } : p)) ?? ps,
    );
    await api.updatePaper(id, patch).catch((e: Error) => setError(e.message));
    if ("folder" in patch)
      api
        .folders()
        .then(setFolders)
        .catch(() => undefined);
  };

  const folderAction = async (
    action: "create" | "rename" | "delete",
    path: string,
    to?: string,
  ) => {
    try {
      setFolders(await api.folderAction(action, path, to));
      if (action !== "create") refresh();
      if (view.kind === "folder" && inFolder(view.path, path)) {
        setView(
          action === "rename" && to
            ? { kind: "folder", path: to + view.path.slice(path.length) }
            : { kind: "all" },
        );
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of papers ?? [])
      for (const t of p.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }, [papers]);

  // Full-text search: papers whose text mentions the query, with where.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      void api
        .searchText(q)
        .then((r) => alive && setTextHits(Object.fromEntries(r.hits.map((h) => [h.id, h]))))
        .catch(() => undefined);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);
  const shownHits = query.trim().length >= 2 ? textHits : NO_HITS;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = (papers ?? []).filter((p) => {
      if (view.kind === "favorites" && !p.favorite) return false;
      if (view.kind === "recent" && !p.lastOpenedAt) return false;
      if (view.kind === "nopdf" && !p.noPdf) return false;
      if (view.kind === "folder" && !inFolder(p.folder, view.path))
        return false;
      if (view.kind === "tag" && !(p.tags ?? []).includes(view.tag))
        return false;
      if (!q) return true;
      return (
        [p.title, p.authors ?? "", p.fileName, p.memo ?? "", p.citeKey ?? "", p.doi ?? "", ...(p.tags ?? [])].some((s) =>
          s.toLowerCase().includes(q),
        ) || !!shownHits[p.id]
      );
    });
    const by: Record<Sort, (a: PaperMeta, b: PaperMeta) => number> = {
      recent: (a, b) =>
        (b.lastOpenedAt ?? b.addedAt).localeCompare(
          a.lastOpenedAt ?? a.addedAt,
        ),
      added: (a, b) => b.addedAt.localeCompare(a.addedAt),
      title: (a, b) => a.title.localeCompare(b.title),
      year: (a, b) => (b.year ?? 0) - (a.year ?? 0),
      cited: (a, b) => (b.citations ?? -1) - (a.citations ?? -1),
    };
    list = [...list].sort(view.kind === "recent" ? by.recent : by[sort]);
    return list;
  }, [papers, view, query, sort, shownHits]);

  const viewTitle =
    view.kind === "all"
      ? "전체 논문"
      : view.kind === "favorites"
        ? "즐겨찾기"
        : view.kind === "recent"
          ? "최근 읽은 논문"
          : view.kind === "nopdf"
            ? "PDF 없는 논문"
            : view.kind === "folder"
              ? view.path.split("/").join(" / ")
              : `#${view.tag}`;

  return (
    <div
      {...themeProps(settings)}
      className="reader-root min-h-dvh bg-[#f7f8fa]"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(false);
        void uploadFiles(e.dataTransfer.files);
      }}
    >
      <header className="sticky top-0 z-20 border-b border-gray-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[86rem] items-center gap-3 px-5">
          <EclipseLogo />
          <span className="text-sm text-gray-400 max-sm:hidden">
            내 논문 라이브러리
          </span>
          <div className="ml-auto">
            <ProviderControls />
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[86rem] gap-6 px-5 py-6 max-md:flex-col">
        <LibrarySidebar
          papers={papers ?? []}
          folders={folders}
          tags={tags}
          view={view}
          onView={setView}
          onFolderAction={folderAction}
          onDropPaper={(id, folder) => void patchPaper(id, { folder })}
          onDropFiles={(files, folder) => void uploadFiles(files, folder)}
        />

        <main className="min-w-0 flex-1">
          <section
            className={cn(
              "rounded-2xl border-2 border-dashed bg-white p-5 transition-colors",
              dragOver ? "border-violet-400 bg-violet-50" : "border-gray-200",
            )}
          >
            <div className="flex flex-col gap-4 md:flex-row md:items-center">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex items-center justify-center gap-2 rounded-xl bg-[#2e2e2e] px-5 py-3 text-sm font-semibold text-white hover:bg-black"
              >
                <Upload className="size-4" /> PDF 올리기
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void uploadFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <span className="text-center text-sm text-gray-400">또는</span>
              <form
                onSubmit={importUrl}
                className="flex flex-1 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 focus-within:border-violet-400"
              >
                <Link2 className="size-4 shrink-0 text-gray-400" />
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="arXiv 링크·ID, DOI(예: 10.1145/…) 또는 PDF URL"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700"
                >
                  가져오기
                </button>
              </form>
            </div>
            <p className="mt-3 text-xs text-gray-400">
              PDF를 이 화면이나 왼쪽 폴더에 끌어다 놓아도 돼요
              {currentFolder
                ? ` (지금은 "${leaf(currentFolder)}" 폴더에 저장)`
                : ""}
              . 논문과 요약·번역·채팅 기록은 이 컴퓨터의 홈 폴더 안{" "}
              <code>Eclipse</code> 폴더에 저장돼서, 앱을 지우거나 업데이트해도 그대로 남아요.
            </p>
            {busy && (
              <p className="mt-3 flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="size-4 animate-spin" /> {busy}
              </p>
            )}
            {zotero?.enabled && zotero.running && zotero.total > 0 && (
              <p data-zotero className="mt-3 flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="size-4 animate-spin" /> Zotero에서 논문 가져오는 중 {zotero.done}/{zotero.total}
              </p>
            )}
            {x?.connected && x.running && (x.phase === "bookmarks" ? x.read > 0 : x.total > 0) && (
              <p data-x className="mt-3 flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="size-4 animate-spin" />{" "}
                {x.phase === "bookmarks" ? `X 북마크 읽는 중 ${x.read}개` : `X 북마크의 논문 가져오는 중 ${x.done}/${x.total}`}
              </p>
            )}
            {notice && (
              <p data-notice className="mt-3 flex items-center gap-2 text-sm text-amber-700">
                {notice}
                <button type="button" aria-label="닫기" onClick={() => setNotice(null)} className="rounded p-0.5 hover:bg-amber-50">
                  <X className="size-3.5" />
                </button>
              </p>
            )}
            {error && (
              <p className="mt-3 flex items-center gap-2 text-sm text-red-600">
                {error}
                <button
                  type="button"
                  aria-label="닫기"
                  onClick={() => setError(null)}
                  className="rounded p-0.5 hover:bg-red-50"
                >
                  <X className="size-3.5" />
                </button>
              </p>
            )}
          </section>

          {view.kind === "all" && !query.trim() && (
            <ContinueReading papers={papers ?? []} />
          )}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">
              {viewTitle}{" "}
              <span className="text-sm font-normal text-gray-400">
                {papers ? filtered.length : ""}
              </span>
            </h2>
            <div className="ml-auto flex items-center gap-2">
              <ExportBibMenu ids={filtered.map((p) => p.id)} name={viewTitle} />
              {view.kind !== "recent" && (
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  aria-label="정렬"
                  className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm text-gray-700 outline-none"
                >
                  <option value="recent">최근 읽은 순</option>
                  <option value="added">추가한 순</option>
                  <option value="title">제목 순</option>
                  <option value="year">출판 연도 순</option>
                  <option value="cited">인용 많은 순</option>
                </select>
              )}
              <div className="flex w-64 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-1.5 max-sm:w-44">
                <Search className="size-4 text-gray-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="제목·저자·태그·본문 검색"
                  aria-label="논문 검색"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
              </div>
            </div>
          </div>

          {papers === null ? (
            <p className="mt-6 flex items-center gap-2 text-sm text-gray-500">
              <Loader2 className="size-4 animate-spin" /> 불러오는 중…
            </p>
          ) : filtered.length === 0 ? (
            <p className="mt-10 text-center text-sm text-gray-500">
              {papers.length === 0
                ? "아직 논문이 없어요. PDF를 올리거나 arXiv 링크를 붙여넣어 보세요. Zotero를 쓴다면 설정(⚙) → Zotero 연동을 켜 보세요."
                : query
                  ? "검색 결과가 없어요."
                  : view.kind === "folder"
                    ? "이 폴더는 비어 있어요. 논문 카드를 왼쪽 폴더로 끌어다 놓으세요."
                    : "해당하는 논문이 없어요."}
            </p>
          ) : (
            <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((p) => (
                <PaperCard
                  key={p.id}
                  paper={p}
                  folders={folders}
                  showFolder={view.kind !== "folder"}
                  onPatch={(patch) => void patchPaper(p.id, patch)}
                  onTag={(t) => setView({ kind: "tag", tag: t })}
                  onDeleted={refresh}
                  hit={shownHits[p.id]}
                  query={query.trim()}
                />
              ))}
            </ul>
          )}
        </main>
      </div>
    </div>
  );
}

// ---------- sidebar: views, folder tree, tags ----------

function LibrarySidebar({
  papers,
  folders,
  tags,
  view,
  onView,
  onFolderAction,
  onDropPaper,
  onDropFiles,
}: {
  papers: PaperMeta[];
  folders: string[];
  tags: [string, number][];
  view: View;
  onView: (v: View) => void;
  onFolderAction: (
    action: "create" | "rename" | "delete",
    path: string,
    to?: string,
  ) => Promise<void>;
  onDropPaper: (id: string, folder: string | null) => void;
  onDropFiles: (files: FileList, folder: string | null) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<
    | { mode: "create"; parent: string | null }
    | { mode: "rename"; path: string }
    | null
  >(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const count = (f: string) =>
    papers.filter((p) => inFolder(p.folder, f)).length;
  const children = (parent: string | null) =>
    folders.filter((f) => parentOf(f) === parent);

  const dropProps = (folder: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (
        !e.dataTransfer.types.includes(PAPER_MIME) &&
        !e.dataTransfer.types.includes("Files")
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(folder ?? "");
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      const id = e.dataTransfer.getData(PAPER_MIME);
      if (id) onDropPaper(id, folder);
      else if (e.dataTransfer.files.length)
        onDropFiles(e.dataTransfer.files, folder);
    },
  });

  const item = (active: boolean, extra?: string) =>
    cn(
      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
      active
        ? "bg-violet-50 font-semibold text-violet-700"
        : "text-gray-700 hover:bg-gray-100",
      extra,
    );

  const renderFolder = (f: string, depth: number): React.ReactNode => {
    const kids = children(f);
    const expanded = open.has(f);
    const active = view.kind === "folder" && view.path === f;
    if (editing?.mode === "rename" && editing.path === f)
      return (
        <div key={f} style={{ paddingLeft: depth * 14 }}>
          <NameInput
            initial={leaf(f)}
            onDone={(name) => {
              setEditing(null);
              const parent = parentOf(f);
              if (name && name !== leaf(f))
                void onFolderAction(
                  "rename",
                  f,
                  parent ? `${parent}/${name}` : name,
                );
            }}
          />
        </div>
      );
    return (
      <div key={f}>
        <div
          className="group relative"
          style={{ paddingLeft: depth * 14 }}
          {...dropProps(f)}
        >
          <button
            type="button"
            onClick={() => onView({ kind: "folder", path: f })}
            className={item(
              active,
              cn("group-hover:pr-18", active && "pointer-coarse:pr-18", dropTarget === f && "ring-2 ring-violet-400"),
            )}
            data-folder={f}
            title={leaf(f)}
          >
            <span
              role="button"
              tabIndex={-1}
              aria-label={expanded ? "접기" : "펼치기"}
              onClick={(e) => {
                e.stopPropagation();
                setOpen((s) => {
                  const n = new Set(s);
                  if (n.has(f)) n.delete(f);
                  else n.add(f);
                  return n;
                });
              }}
              className={cn(
                "-ml-1 shrink-0 rounded p-0.5 hover:bg-gray-200",
                kids.length === 0 && "invisible",
              )}
            >
              <ChevronRight
                className={cn(
                  "size-3.5 transition-transform",
                  expanded && "rotate-90",
                )}
              />
            </span>
            <Folder className="size-4 shrink-0 text-gray-400" />
            <span className="truncate">{leaf(f)}</span>
            <span className="ml-auto shrink-0 text-xs font-normal text-gray-400 group-hover:hidden">
              {count(f)}
            </span>
          </button>
          <div className={cn("absolute top-1/2 right-1 hidden -translate-y-1/2 items-center group-hover:flex", active && "pointer-coarse:flex")}>
            <button
              type="button"
              title="하위 폴더 만들기"
              aria-label="하위 폴더 만들기"
              onClick={() => {
                setOpen((s) => new Set(s).add(f));
                setEditing({ mode: "create", parent: f });
              }}
              className="rounded p-1 text-gray-500 hover:bg-gray-200"
            >
              <FolderPlus className="size-3.5" />
            </button>
            <button
              type="button"
              title="이름 바꾸기"
              aria-label="이름 바꾸기"
              onClick={() => setEditing({ mode: "rename", path: f })}
              className="rounded p-1 text-gray-500 hover:bg-gray-200"
            >
              <Pencil className="size-3.5" />
            </button>
            <button
              type="button"
              title="폴더 삭제"
              aria-label="폴더 삭제"
              onClick={() => {
                if (
                  confirm(
                    `"${leaf(f)}" 폴더를 삭제할까요? 안의 논문은 지워지지 않고 상위 폴더로 옮겨져요.`,
                  )
                )
                  void onFolderAction("delete", f);
              }}
              className="rounded p-1 text-gray-500 hover:bg-gray-200 hover:text-red-600"
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        </div>
        {(expanded || (editing?.mode === "create" && editing.parent === f)) && (
          <>
            {kids.map((k) => renderFolder(k, depth + 1))}
            {editing?.mode === "create" && editing.parent === f && (
              <div style={{ paddingLeft: (depth + 1) * 14 }}>
                <NameInput
                  initial=""
                  onDone={(name) => {
                    setEditing(null);
                    if (name) void onFolderAction("create", `${f}/${name}`);
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <aside className="w-60 shrink-0 space-y-5 max-md:w-full lg:w-[21rem]">
      <nav className="space-y-0.5">
        <button
          type="button"
          onClick={() => onView({ kind: "all" })}
          className={item(
            view.kind === "all",
            dropTarget === "" ? "ring-2 ring-violet-400" : "",
          )}
          {...dropProps(null)}
        >
          <LibraryIcon className="size-4 text-gray-400" /> 전체 논문{" "}
          <span className="ml-auto text-xs font-normal text-gray-400">
            {papers.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onView({ kind: "favorites" })}
          className={item(view.kind === "favorites")}
        >
          <Star className="size-4 text-gray-400" /> 즐겨찾기
          <span className="ml-auto text-xs font-normal text-gray-400">
            {papers.filter((p) => p.favorite).length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onView({ kind: "recent" })}
          className={item(view.kind === "recent")}
        >
          <Clock className="size-4 text-gray-400" /> 최근 읽음
        </button>
        {papers.some((p) => p.noPdf) && (
          <button
            type="button"
            onClick={() => onView({ kind: "nopdf" })}
            className={item(view.kind === "nopdf")}
          >
            <FileX2 className="size-4 text-gray-400" /> PDF 없음
            <span className="ml-auto text-xs font-normal text-gray-400">
              {papers.filter((p) => p.noPdf).length}
            </span>
          </button>
        )}
      </nav>

      <div>
        <div className="mb-1 flex items-center px-2.5 text-xs font-semibold text-gray-500">
          폴더
          <button
            type="button"
            title="새 폴더"
            aria-label="새 폴더"
            onClick={() => setEditing({ mode: "create", parent: null })}
            className="ml-auto rounded p-1 hover:bg-gray-200"
          >
            <FolderPlus className="size-3.5" />
          </button>
        </div>
        <div className="space-y-0.5">
          {children(null).map((f) => renderFolder(f, 0))}
          {editing?.mode === "create" && editing.parent === null && (
            <NameInput
              initial=""
              onDone={(name) => {
                setEditing(null);
                if (name) void onFolderAction("create", name);
              }}
            />
          )}
          {folders.length === 0 && editing === null && (
            <p className="px-2.5 text-xs leading-5 text-gray-400">
              폴더를 만들고 논문 카드를 끌어다 놓아 정리하세요.
            </p>
          )}
        </div>
      </div>

      {tags.length > 0 && (
        <div>
          <div className="mb-1.5 px-2.5 text-xs font-semibold text-gray-500">
            태그
          </div>
          <div className="flex flex-wrap gap-1.5 px-2">
            {tags.map(([t, n]) => (
              <button
                key={t}
                type="button"
                onClick={() => onView({ kind: "tag", tag: t })}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs",
                  view.kind === "tag" && view.tag === t
                    ? "border-violet-300 bg-violet-50 text-violet-700"
                    : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50",
                )}
              >
                #{t} <span className="text-gray-400">{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

function NameInput({
  initial,
  onDone: done,
}: {
  initial: string;
  onDone: (name: string | null) => void;
}) {
  const finished = useRef(false);
  // Submit, blur and Escape can all fire; only the first one counts.
  const onDone = (name: string | null) => {
    if (finished.current) return;
    finished.current = true;
    done(name);
  };
  return (
    <form
      className="px-1 py-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(
          (
            (e.currentTarget.elements.namedItem("name") as HTMLInputElement)
              .value || ""
          )
            .replace(/\//g, "-")
            .trim() || null,
        );
      }}
    >
      <input
        name="name"
        autoFocus
        defaultValue={initial}
        placeholder="폴더 이름"
        onBlur={(e) =>
          onDone(e.target.value.replace(/\//g, "-").trim() || null)
        }
        onKeyDown={(e) => e.key === "Escape" && onDone(null)}
        className="w-full rounded-md border border-violet-300 bg-white px-2 py-1 text-sm outline-none"
      />
    </form>
  );
}

// ---------- paper card ----------

function PaperCard({
  paper,
  folders,
  showFolder,
  onPatch,
  onTag,
  onDeleted,
  hit,
  query,
}: {
  hit?: TextHit;
  query?: string;
  paper: PaperMeta;
  folders: string[];
  showFolder: boolean;
  onPatch: (patch: Partial<PaperMeta>) => void;
  onTag: (tag: string) => void;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState<"title" | "tags" | "memo" | null>(null);
  const [menu, setMenu] = useState(false);
  const [bib, setBib] = useState<"busy" | "done" | "fail" | null>(null);
  const [bibOpen, setBibOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [title, setTitle] = useState(paper.title);
  const progress =
    paper.pages > 0 ? Math.round((paper.lastPage / paper.pages) * 100) : 0;
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(PAPER_MIME, paper.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      data-paper={paper.id}
      className="group relative flex flex-col rounded-xl border border-gray-200 bg-white p-4 transition-shadow hover:shadow-md"
    >
      <div className="flex items-start gap-3">
        {paper.noPdf ? (
          <FileX2 className="mt-0.5 size-5 shrink-0 text-gray-400" />
        ) : (
          <FileText className="mt-0.5 size-5 shrink-0 text-violet-500" />
        )}
        {editing === "title" ? (
          <form
            className="relative z-10 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              onPatch({ title, titleSource: "user" });
              setEditing(null);
            }}
          >
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => setEditing(null)}
              className="w-full rounded border border-violet-300 px-2 py-1 text-sm outline-none"
            />
          </form>
        ) : paper.noPdf ? (
          <button
            type="button"
            onClick={() => setInfoOpen(true)}
            className="line-clamp-3 flex-1 pr-6 text-left text-sm leading-5 font-semibold text-gray-900 after:absolute after:inset-0 hover:text-violet-700"
          >
            {paper.title}
          </button>
        ) : (
          <Link
            href={`/paper/${paper.id}`}
            draggable={false}
            className="line-clamp-3 flex-1 pr-6 text-sm leading-5 font-semibold text-gray-900 after:absolute after:inset-0 hover:text-violet-700"
          >
            {paper.title}
          </Link>
        )}
      </div>
      {(paper.authors || paper.year || paper.citations != null) && (
        <p className="mt-1.5 flex items-center gap-1.5 pl-8 text-xs text-gray-500">
          <span className="line-clamp-1 min-w-0">
            {paper.authors}
            {paper.authors && paper.year ? " · " : ""}
            {paper.year}
          </span>
          {paper.citations != null && (
            <span
              title="인용된 횟수 (Semantic Scholar 기준)"
              className="ml-auto shrink-0 rounded-full bg-violet-50 px-1.5 py-px font-medium text-violet-700 tabular-nums"
            >
              인용 {paper.citations.toLocaleString("ko-KR")}
            </span>
          )}
        </p>
      )}
      {hit && hit.page === 0 && (
        <button
          type="button"
          onClick={() => setInfoOpen(true)}
          className="relative z-10 mt-2 ml-8 block rounded-lg bg-amber-50/70 px-2.5 py-1.5 text-left text-xs leading-5 text-gray-600 hover:bg-amber-50"
        >
          <span className="font-medium text-amber-800">서지정보</span>{" "}
          <Highlighted text={hit.snippet} query={query ?? ""} />
        </button>
      )}
      {hit && hit.page > 0 && (
        <Link
          href={`/paper/${paper.id}?page=${hit.page}`}
          className="relative z-10 mt-2 ml-8 block rounded-lg bg-amber-50/70 px-2.5 py-1.5 text-xs leading-5 text-gray-600 hover:bg-amber-50"
        >
          <span className="font-medium text-amber-800">
            본문 {hit.page}쪽{hit.count > 1 ? ` 외 ${hit.count - 1}곳` : ""}
          </span>{" "}
          <Highlighted text={hit.snippet} query={query ?? ""} />
        </Link>
      )}
      {editing === "memo" ? (
        <form
          className="relative z-10 mt-2 pl-8"
          onSubmit={(e) => {
            e.preventDefault();
            const v = (e.currentTarget.elements.namedItem("memo") as HTMLTextAreaElement).value;
            onPatch({ memo: v.trim() });
            setEditing(null);
          }}
        >
          <textarea
            name="memo"
            autoFocus
            rows={3}
            defaultValue={paper.memo ?? ""}
            placeholder="이 논문이 왜 중요한지 적어 두세요 (⌘/Ctrl+Enter로 저장)"
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(null);
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
            }}
            className="w-full resize-none rounded border border-violet-300 px-2 py-1 text-xs leading-5 outline-none"
          />
          <div className="mt-1 flex justify-end gap-1 text-xs">
            <button type="button" onClick={() => setEditing(null)} className="rounded px-2 py-0.5 text-gray-500 hover:bg-gray-100">
              취소
            </button>
            <button type="submit" className="rounded bg-violet-600 px-2 py-0.5 font-medium text-white">
              저장
            </button>
          </div>
        </form>
      ) : (
        paper.memo && (
          <button
            type="button"
            onClick={() => setEditing("memo")}
            title="메모 수정"
            className="relative z-10 mt-2 ml-8 block rounded-lg bg-amber-50 px-2.5 py-1.5 text-left text-xs leading-5 whitespace-pre-line text-amber-900 hover:bg-amber-100"
            data-paper-memo
          >
            {paper.memo}
          </button>
        )
      )}
      {editing === "tags" ? (
        <form
          className="relative z-10 mt-2 pl-8"
          onSubmit={(e) => {
            e.preventDefault();
            const v = (
              e.currentTarget.elements.namedItem("tags") as HTMLInputElement
            ).value;
            onPatch({
              tags: v
                .split(/[,#]/)
                .map((t) => t.trim())
                .filter(Boolean),
            });
            setEditing(null);
          }}
        >
          <input
            name="tags"
            autoFocus
            defaultValue={(paper.tags ?? []).join(", ")}
            placeholder="태그를 쉼표로 구분 (예: RAG, 읽을 것)"
            onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
            className="w-full rounded border border-violet-300 px-2 py-1 text-xs outline-none"
          />
        </form>
      ) : (
        ((paper.tags?.length ?? 0) > 0 || (showFolder && paper.folder)) && (
          <div className="relative z-10 mt-2 flex flex-wrap gap-1 pl-8">
            {showFolder && paper.folder && (
              <span className="flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">
                <Folder className="size-3" /> {leaf(paper.folder)}
              </span>
            )}
            {paper.tags?.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => onTag(t)}
                className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] text-violet-700 hover:bg-violet-100"
              >
                #{t}
              </button>
            ))}
          </div>
        )
      )}
      <div className="mt-auto pt-4 text-xs text-gray-500">
        <div className="flex items-center gap-2">
          <span>{paper.noPdf ? "PDF 없음" : paper.pages ? `${paper.pages}쪽` : "처음 열 때 분석"}</span>
          <span>·</span>
          <span>추가 {new Date(paper.addedAt).toLocaleDateString()}</span>
          {paper.lastOpenedAt && (
            <>
              <span>·</span>
              <span>{paper.lastPage}쪽까지 읽음</span>
            </>
          )}
        </div>
        {paper.citeKey && (
          <button
            type="button"
            title="LaTeX 인용 명령 복사"
            onClick={() => {
              void navigator.clipboard.writeText(`\\cite{${paper.citeKey}}`).then(() => {
                setKeyCopied(true);
                setTimeout(() => setKeyCopied(false), 1200);
              });
            }}
            className="relative z-10 mt-1.5 max-w-full truncate rounded bg-gray-50 px-1.5 py-0.5 font-mono text-[11px] text-gray-500 hover:bg-violet-50 hover:text-violet-700"
          >
            {keyCopied ? "복사됨" : `\\cite{${paper.citeKey}}`}
          </button>
        )}
        {paper.pages > 0 && (
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-gray-100">
            <div
              className="h-full rounded-full bg-violet-500"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label={paper.favorite ? "즐겨찾기 해제" : "즐겨찾기"}
        aria-pressed={!!paper.favorite}
        onClick={() => onPatch({ favorite: !paper.favorite })}
        className={cn(
          "absolute top-3 right-3 z-10 rounded-md p-1",
          paper.favorite
            ? "text-amber-400"
            : "hidden text-gray-400 group-hover:block hover:text-amber-400 pointer-coarse:block",
        )}
      >
        <Star className={cn("size-4", paper.favorite && "fill-current")} />
      </button>
      {infoOpen && createPortal(<PaperInfoDialog paper={paper} onClose={() => setInfoOpen(false)} />, document.body)}
      {bibOpen && createPortal(<BibtexDialog paper={paper} onClose={() => setBibOpen(false)} />, document.body)}
      <div className="absolute right-3 bottom-3 z-10">
        <button
          type="button"
          aria-label="더보기"
          onClick={() => setMenu((v) => !v)}
          className={cn(
            "rounded-md p-1 text-gray-500 hover:bg-gray-100",
            !menu && "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          <MoreHorizontal className="size-4" />
        </button>
        {menu && (
          <div
            className="absolute right-0 bottom-8 w-52 rounded-xl border border-gray-200 bg-white p-1 text-sm shadow-lg"
            onMouseLeave={() => setMenu(false)}
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setMenu(false);
                setInfoOpen(true);
              }}
            >
              <Info className="size-3.5" /> 문서 정보
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setMenu(false);
                setEditing("title");
              }}
            >
              <Pencil className="size-3.5" /> 제목 수정
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setMenu(false);
                setEditing("tags");
              }}
            >
              <Tag className="size-3.5" /> 태그 편집
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setMenu(false);
                setEditing("memo");
              }}
            >
              <StickyNote className="size-3.5" /> {paper.memo ? "메모 수정" : "메모 달기"}
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setBib("busy");
                void api
                  .bibtex(paper.id)
                  .then((r) => {
                    if (!r.bibtex) throw new Error("none");
                    return navigator.clipboard.writeText(r.bibtex);
                  })
                  .then(() => setBib("done"))
                  .catch(() => setBib("fail"))
                  .finally(() => setTimeout(() => setBib(null), 1800));
              }}
            >
              <Quote className="size-3.5" />
              {bib === "busy" ? "BibTeX 가져오는 중…" : bib === "done" ? "BibTeX 복사됨" : bib === "fail" ? "BibTeX를 못 찾았어요" : "BibTeX 복사"}
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100"
              onClick={() => {
                setMenu(false);
                setBibOpen(true);
              }}
            >
              <FileCode2 className="size-3.5" /> BibTeX 보기·편집
            </button>
            <label className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-gray-100">
              <FolderInput className="size-3.5 shrink-0" />
              <select
                aria-label="폴더로 이동"
                value={paper.folder ?? ""}
                onChange={(e) => {
                  onPatch({ folder: e.target.value || null });
                  setMenu(false);
                }}
                className="min-w-0 flex-1 bg-transparent outline-none"
              >
                <option value="">폴더 없음</option>
                {folders.map((f) => (
                  <option key={f} value={f}>
                    {f.split("/").join(" / ")}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-red-600 hover:bg-red-50"
              onClick={() => {
                setMenu(false);
                if (
                  confirm(
                    `"${paper.title}"을(를) 삭제할까요? 요약·번역·채팅 기록도 함께 지워져요.`,
                  )
                )
                  void api.deletePaper(paper.id).then(onDeleted);
              }}
            >
              <Trash2 className="size-3.5" /> 삭제
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

/** "이어 읽기": the papers opened most recently, with where you left off. */
function ContinueReading({ papers }: { papers: PaperMeta[] }) {
  const recent = papers
    .filter((p) => p.lastOpenedAt)
    .sort((a, b) => b.lastOpenedAt!.localeCompare(a.lastOpenedAt!))
    .slice(0, 4);
  if (recent.length === 0) return null;
  return (
    <section className="mt-6" data-continue-reading>
      <h2 className="mb-2.5 flex items-center gap-1.5 text-sm font-semibold text-gray-700">
        <Clock className="size-4 text-gray-400" /> 이어 읽기
      </h2>
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        {recent.map((p) => {
          const progress = p.pages > 0 ? Math.round((p.lastPage / p.pages) * 100) : 0;
          return (
            <Link
              key={p.id}
              href={`/paper/${p.id}`}
              className="flex flex-col rounded-xl border border-gray-200 bg-white p-3 transition-shadow hover:shadow-md"
            >
              <span className="line-clamp-2 text-[13px] leading-5 font-semibold text-gray-900">{p.title}</span>
              <span className="mt-auto pt-2 text-[11px] text-gray-500">
                {timeAgo(p.lastOpenedAt)} · {p.lastPage}
                {p.pages ? `/${p.pages}` : ""}쪽
              </span>
              {p.pages > 0 && (
                <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-gray-100">
                  <span className="block h-full rounded-full bg-violet-500" style={{ width: `${progress}%` }} />
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/** The snippet with the searched words marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
  return (
    <span className="line-clamp-2">
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark key={i} className="rounded-sm bg-amber-200/80 px-0.5 text-gray-900">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </span>
  );
}
