import "server-only";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat, writeFile, rename } from "node:fs/promises";
import { constants, cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { arxivIdOf } from "./paperTitle";
import type { ChatMessage, ExplanationEntry, PaperMeta } from "./types";

/**
 * Papers live on local disk:
 *   <root>/library.json            list of PaperMeta
 *   <root>/<id>/paper.pdf          (none when `noPdf`: only the details are known)
 *   <root>/<id>/text.json          page texts (extracted in the browser by pdf.js)
 *   <root>/<id>/summary.md
 *   <root>/<id>/chat.json
 *   <root>/<id>/explanations.json
 *   <root>/<id>/translations.json  { [page]: markdown }
 */
/**
 * The library lives outside the app folder (default: ~/Eclipse), so deleting, re-cloning or
 * updating the app never touches your papers. ECLIPSE_LIBRARY_DIR overrides it.
 */
export const LIBRARY_ROOT = path.resolve(
  /*turbopackIgnore: true*/ process.env.ECLIPSE_LIBRARY_DIR ?? path.join(/*turbopackIgnore: true*/ os.homedir(), "Eclipse"),
);

/** Older versions kept the library inside the app folder (`.eclipse`); copy it over once. */
function migrateLegacyLibrary() {
  if (process.env.ECLIPSE_LIBRARY_DIR) return;
  const legacy = path.join(/*turbopackIgnore: true*/ process.cwd(), ".eclipse");
  try {
    if (!existsSync(path.join(legacy, "library.json")) || existsSync(path.join(LIBRARY_ROOT, "library.json"))) return;
    mkdirSync(LIBRARY_ROOT, { recursive: true });
    cpSync(legacy, LIBRARY_ROOT, { recursive: true, errorOnExist: false, force: false });
    writeFileSync(
      path.join(legacy, "MOVED.txt"),
      `이 폴더의 논문과 기록은 ${LIBRARY_ROOT} 로 복사되었고, 이제 그곳을 사용합니다.\n확인한 뒤에는 이 .eclipse 폴더를 지워도 됩니다.\n`,
    );
    console.log(`[Eclipse] library copied from ${legacy} to ${LIBRARY_ROOT}`);
  } catch (e) {
    console.error(`[Eclipse] could not copy the old library (${legacy}):`, e);
  }
}
migrateLegacyLibrary();

const ID_RE = /^[a-f0-9-]{36}$/;

export function assertId(id: string): string {
  if (!ID_RE.test(id)) throw new Error("invalid paper id");
  return id;
}

function paperDir(id: string) {
  return path.join(LIBRARY_ROOT, assertId(id));
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, data: unknown, indent = 2) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, indent));
  await rename(tmp, file);
}

// Serialize library.json writes so concurrent requests don't clobber each other. The queue is global
// because each API route may load its own copy of this module, and a Zotero import writes for a while.
const lock = globalThis as typeof globalThis & { __eclipseLibraryQueue?: Promise<unknown> };
function withLibraryLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = (lock.__eclipseLibraryQueue ?? Promise.resolve()).then(fn, fn);
  lock.__eclipseLibraryQueue = run.catch(() => undefined);
  return run;
}

const libraryFile = () => path.join(LIBRARY_ROOT, "library.json");

export async function listPapers(): Promise<PaperMeta[]> {
  const papers = await readJson<PaperMeta[]>(libraryFile(), []);
  return papers.sort((a, b) => (b.lastOpenedAt ?? b.addedAt).localeCompare(a.lastOpenedAt ?? a.addedAt));
}

export async function getPaper(id: string): Promise<PaperMeta | null> {
  assertId(id);
  return (await readJson<PaperMeta[]>(libraryFile(), [])).find((p) => p.id === id) ?? null;
}

export async function findBySource(source: string): Promise<PaperMeta | null> {
  const papers = await readJson<PaperMeta[]>(libraryFile(), []);
  return preferPdf(papers.filter((p) => p.source === source));
}

const preferPdf = (papers: PaperMeta[]): PaperMeta | null => papers.find((p) => !p.noPdf) ?? papers[0] ?? null;
const titleKey = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** A paper already in the library, recognised by its details alone: same arXiv paper, DOI or full title. */
export async function findByDetails(q: { arxiv?: string | null; doi?: string | null; title?: string }): Promise<PaperMeta | null> {
  const papers = await readJson<PaperMeta[]>(libraryFile(), []);
  const arxiv = arxivBase(q.arxiv ?? null);
  const doi = q.doi?.toLowerCase();
  const title = titleKey(q.title ?? "");
  return preferPdf(
    papers.filter(
      (p) =>
        (arxiv && arxivBase(arxivIdOf(p.source, p.fileName)) === arxiv) ||
        (doi && p.doi?.toLowerCase() === doi) ||
        (title.length >= 12 && titleKey(p.title) === title),
    ),
  );
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const arxivBase = (id: string | null) => id?.replace(/v\d+$/, "") ?? null;

/** A paper already in the library that is this PDF: same file bytes, or the same arXiv paper. */
export async function findDuplicate(pdf: Buffer, fileName: string, source: string | null): Promise<PaperMeta | null> {
  const hash = sha256(pdf);
  const papers = await readJson<PaperMeta[]>(libraryFile(), []);
  const arxiv = arxivBase(arxivIdOf(source, fileName));
  const byArxiv = arxiv ? preferPdf(papers.filter((p) => arxivBase(arxivIdOf(p.source, p.fileName)) === arxiv)) : null;
  if (byArxiv) return byArxiv;
  for (const p of papers) {
    if (p.noPdf) continue;
    if (!p.sha256) {
      // Papers added before fingerprints existed: hash them once.
      const bytes = await readFile(path.join(paperDir(p.id), "paper.pdf")).catch(() => null);
      if (!bytes) continue;
      p.sha256 = sha256(bytes);
      await updatePaper(p.id, { sha256: p.sha256 });
    }
    if (p.sha256 === hash) return p;
  }
  return null;
}

/**
 * Copies a file; where the file system can (APFS, Btrfs), the copy shares its disk space with the original.
 * Node only asks for that on Linux, so macOS goes through `cp -c`.
 */
async function cloneFile(from: string, to: string) {
  if (process.platform === "darwin") {
    try {
      await promisify(execFile)("/bin/cp", ["-c", from, to]);
      return;
    } catch {
      /* another disk or file system: copy normally */
    }
  }
  await copyFile(from, to, constants.COPYFILE_FICLONE);
}

/** `known`: details already known about the paper. `file`: where `pdf` was read from, if it is on this disk. */
export async function addPaper(
  pdf: Buffer,
  fileName: string,
  source: string | null,
  { known, file }: { known?: Partial<Omit<PaperMeta, "id">>; file?: string } = {},
): Promise<PaperMeta> {
  const id = randomUUID();
  await writePdf(id, pdf, file);
  return insertPaper({
    id,
    title: fileName.replace(/\.pdf$/i, ""),
    fileName,
    source,
    pages: 0,
    addedAt: new Date().toISOString(),
    lastOpenedAt: null,
    lastPage: 1,
    hasText: false,
    sha256: sha256(pdf),
    ...known,
  });
}

/** A paper without a PDF: only its details, until `attachPdf`. */
export async function addRecord(title: string, source: string | null, known: Partial<Omit<PaperMeta, "id">>): Promise<PaperMeta> {
  return insertPaper({
    id: randomUUID(),
    title,
    fileName: "",
    source,
    pages: 0,
    addedAt: new Date().toISOString(),
    lastOpenedAt: null,
    lastPage: 1,
    hasText: false,
    ...known,
    noPdf: true,
  });
}

/** Gives a paper that only had its details the PDF; everything else about it stays. */
export async function attachPdf(id: string, pdf: Buffer, fileName: string, file?: string): Promise<PaperMeta | null> {
  await writePdf(id, pdf, file);
  return updatePaper(id, { noPdf: undefined, fileName, sha256: sha256(pdf), pages: 0, lastPage: 1, hasText: false });
}

async function writePdf(id: string, pdf: Buffer, file?: string) {
  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-")
    throw new Error("PDF 파일이 아니에요 (로그인·보안 확인 웹페이지가 대신 받아졌을 수 있어요). 브라우저에서 PDF를 내려받아 끌어다 놓아 주세요.");
  await mkdir(paperDir(id), { recursive: true });
  if (file) await cloneFile(file, path.join(paperDir(id), "paper.pdf"));
  else await writeFile(path.join(paperDir(id), "paper.pdf"), pdf);
}

async function insertPaper(meta: PaperMeta): Promise<PaperMeta> {
  await withLibraryLock(async () => {
    const papers = await readJson<PaperMeta[]>(libraryFile(), []);
    papers.push(meta);
    await writeJson(libraryFile(), papers);
  });
  return meta;
}

export async function updatePaper(id: string, patch: Partial<Omit<PaperMeta, "id">>): Promise<PaperMeta | null> {
  assertId(id);
  return withLibraryLock(async () => {
    const papers = await readJson<PaperMeta[]>(libraryFile(), []);
    const i = papers.findIndex((p) => p.id === id);
    if (i < 0) return null;
    papers[i] = { ...papers[i], ...patch, id };
    await writeJson(libraryFile(), papers);
    return papers[i];
  });
}

export async function deletePaper(id: string): Promise<boolean> {
  assertId(id);
  return withLibraryLock(async () => {
    const papers = await readJson<PaperMeta[]>(libraryFile(), []);
    const next = papers.filter((p) => p.id !== id);
    if (next.length === papers.length) return false;
    await writeJson(libraryFile(), next);
    await rm(paperDir(id), { recursive: true, force: true });
    return true;
  });
}

export async function readPdf(id: string): Promise<Buffer> {
  return readFile(path.join(paperDir(id), "paper.pdf"));
}

export async function savePageTexts(id: string, pages: string[]) {
  await writeJson(path.join(paperDir(id), "text.json"), pages);
}

export async function readPageTexts(id: string): Promise<string[]> {
  return readJson<string[]>(path.join(paperDir(id), "text.json"), []);
}

export async function readSummary(id: string): Promise<string | null> {
  try {
    return await readFile(path.join(paperDir(id), "summary.md"), "utf8");
  } catch {
    return null;
  }
}

export async function saveSummary(id: string, md: string) {
  await mkdir(paperDir(id), { recursive: true });
  await writeFile(path.join(paperDir(id), "summary.md"), md);
}

export const readChat = (id: string) => readJson<ChatMessage[]>(path.join(paperDir(id), "chat.json"), []);
export const saveChat = (id: string, msgs: ChatMessage[]) => writeJson(path.join(paperDir(id), "chat.json"), msgs);

export const readExplanations = (id: string) =>
  readJson<ExplanationEntry[]>(path.join(paperDir(id), "explanations.json"), []);
export const saveExplanations = (id: string, list: ExplanationEntry[]) =>
  writeJson(path.join(paperDir(id), "explanations.json"), list);

export const readTranslations = (id: string) =>
  readJson<Record<string, string>>(path.join(paperDir(id), "translations.json"), {});
export const saveTranslations = (id: string, t: Record<string, string>) =>
  writeJson(path.join(paperDir(id), "translations.json"), t);

// ---------- library folders ----------

/** Normalises a folder path ("A / B/" → "A/B"); null for the library root. */
export function cleanFolder(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const parts = v
    .split("/")
    .map((s) => s.trim().replace(/[\u0000-\u001f]/g, "").slice(0, 60))
    .filter(Boolean)
    .slice(0, 6);
  return parts.length ? parts.join("/") : null;
}

const foldersFile = () => path.join(LIBRARY_ROOT, "folders.json");

export async function listFolders(): Promise<string[]> {
  const saved = await readJson<string[]>(foldersFile(), []);
  const used = (await readJson<PaperMeta[]>(libraryFile(), [])).map((p) => p.folder).filter((f): f is string => !!f);
  const all = new Set<string>();
  for (const f of [...saved, ...used]) {
    const parts = f.split("/");
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join("/"));
  }
  return [...all].sort((a, b) => a.localeCompare(b));
}

const within = (f: string | null | undefined, root: string) => !!f && (f === root || f.startsWith(`${root}/`));

/** create / rename (also moves papers and subfolders) / delete (papers go to the parent folder). */
export async function changeFolder(action: "create" | "rename" | "delete", from: string, to?: string | null): Promise<string[]> {
  return withLibraryLock(async () => {
    const folders = await listFolders();
    const papers = await readJson<PaperMeta[]>(libraryFile(), []);
    let next = folders;
    if (action === "create") {
      next = [...folders, from];
    } else if (action === "rename" && to) {
      if (within(to, from)) throw new Error("cannot move a folder into itself");
      const swap = (f: string) => (within(f, from) ? to + f.slice(from.length) : f);
      next = folders.map(swap);
      for (const p of papers) if (within(p.folder, from)) p.folder = swap(p.folder!);
    } else if (action === "delete") {
      const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : null;
      next = folders.filter((f) => !within(f, from));
      for (const p of papers) if (within(p.folder, from)) p.folder = parent;
    }
    await writeJson(foldersFile(), [...new Set(next)]);
    await writeJson(libraryFile(), papers);
    return listFolders();
  });
}

/** Small per-paper JSON documents (highlights, references, keywords, tl;dr, …). */
export const PAPER_DOCS = ["highlights", "references", "keywords", "tldr", "refsummaries", "autohl", "note", "drawings", "related", "chats", "bibtex", "zotero"] as const;
export type PaperDoc = (typeof PAPER_DOCS)[number];

export const readDoc = <T>(id: string, doc: PaperDoc, fallback: T) =>
  readJson<T>(path.join(paperDir(id), `${doc}.json`), fallback);
export const saveDoc = (id: string, doc: PaperDoc, value: unknown) =>
  writeJson(path.join(paperDir(id), `${doc}.json`), value);

/** Lists that several devices add to at the same time: handwriting and highlights. */
export const SHARED_LISTS = ["highlights", "drawings"] as const;
export type SharedList = (typeof SHARED_LISTS)[number];
interface Item {
  id: string;
}

/** Changes when the document does, so a device can ask for it only when there is something new. */
export async function docVersion(id: string, doc: PaperDoc): Promise<string> {
  const s = await stat(path.join(paperDir(id), `${doc}.json`)).catch(() => null);
  return s ? `"${Math.round(s.mtimeMs * 1000)}-${s.size}"` : '"none"';
}

const listQueues = globalThis as typeof globalThis & { __eclipseLists?: Map<string, Promise<unknown>> };

/**
 * Adds, replaces (same id) and removes items of a list, leaving the rest as it is on disk: what another device
 * saved a moment ago stays. Changes to one list wait for each other. Returns the versions before and after, so a
 * device that had the version before knows the one after without fetching the list.
 */
export async function changeList(id: string, doc: SharedList, { put = [], remove = [] }: { put?: Item[]; remove?: string[] }): Promise<{ before: string; after: string }> {
  assertId(id);
  const queues = (listQueues.__eclipseLists ??= new Map());
  const key = `${id}/${doc}`;
  const change = async () => {
    const before = await docVersion(id, doc);
    const gone = new Set(remove);
    const fresh = new Map(put.map((i) => [i.id, i]));
    const list = ((await readDoc<Item[] | null>(id, doc, null)) ?? []).filter((i) => !gone.has(i.id) || fresh.has(i.id));
    const next = list.map((i) => {
      const changed = fresh.get(i.id);
      fresh.delete(i.id);
      return changed ?? i;
    });
    // Handwriting has thousands of numbers: one line each would make the file several times larger.
    await writeJson(path.join(paperDir(id), `${doc}.json`), [...next, ...fresh.values()], doc === "drawings" ? 0 : 2);
    return { before, after: await docVersion(id, doc) };
  };
  const run = (queues.get(key) ?? Promise.resolve()).then(change, change);
  const settled = run.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => queues.get(key) === settled && queues.delete(key));
  return run;
}

/** App-wide JSON cache file (e.g. paper metadata lookups), outside any paper folder. */
export const readCache = <T>(name: string, fallback: T) => readJson<T>(path.join(LIBRARY_ROOT, `_${name}.json`), fallback);
export const saveCache = (name: string, value: unknown) => writeJson(path.join(LIBRARY_ROOT, `_${name}.json`), value);
