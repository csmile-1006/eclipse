import "server-only";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanDoi, isDoi } from "./bibtex";
import { arxivIdOf, isPlaceholderTitle } from "./paperTitle";
import {
  addPaper,
  addRecord,
  attachPdf,
  cleanFolder,
  findByDetails,
  findDuplicate,
  listPapers,
  readCache,
  readDoc,
  readPdf,
  saveCache,
  saveDoc,
  updatePaper,
} from "./storage";
import type { PaperMeta, ZoteroRecord, ZoteroStatus } from "./types";
import { convertAnnotations, type ZoteroAnnotation } from "./zoteroAnnotations";

/**
 * One-way link from the Zotero library on this computer: Zotero → Eclipse. Zotero's files are only read.
 *   - every item becomes a paper (`noPdf` when only its details are there); its collection becomes the folder
 *   - everything Zotero knows about it is kept in the paper's zotero.json; highlights, drawings and your
 *     notes also go where Eclipse keeps its own
 *   - details changed in Zotero later are carried over, unless you changed them in Eclipse
 *   - nothing is deleted: a paper removed from Zotero stays here, one deleted here isn't imported again
 * State is kept in <library>/_zotero.json.
 */

/** The details Eclipse takes from Zotero. */
interface Details {
  title: string;
  authors: string;
  year: number | null;
  doi: string | null;
  folder: string | null;
  tags: string[];
}

interface ZoteroItem extends Details {
  key: string;
  /** Its PDF on this computer. */
  file: string | null;
  /** The PDF's file name, also when the file isn't here. */
  fileName: string;
  source: string | null;
  addedAt: string;
  /** Every collection the item is in, as folder paths. */
  folders: string[];
  record: ZoteroRecord;
  annotations: ZoteroAnnotation[];
}

interface Link {
  paperId: string;
  /** Zotero's details at the last sync. */
  seen: Details;
  /** Fingerprint of the record saved in zotero.json. */
  record?: string;
  /** Notes and annotations already brought over, so ones you delete here don't come back. */
  done?: string[];
}

interface State {
  enabled: boolean;
  /** Data folder typed by the reader; null to find it automatically. */
  dir: string | null;
  lastSync: string | null;
  /** Zotero item key → the paper it became. */
  links: Record<string, Link>;
}

const EMPTY: State = { enabled: false, dir: null, lastSync: null, links: {} };
const readState = async (): Promise<State> => ({ ...EMPTY, ...(await readCache<Partial<State>>("zotero", {})) });
const saveState = (s: State) => saveCache("zotero", s);

// Shared by all routes and kept across hot reloads.
interface Live {
  run: Promise<void> | null;
  fingerprint: string | null;
  done: number;
  total: number;
  missing: number;
  added: number;
  addedRecords: number;
  annotations: number;
  updated: number;
  failed: string[];
  error: string | null;
}
const holder = globalThis as typeof globalThis & { __eclipseZotero?: Live };
const live: Live = (holder.__eclipseZotero ??= {
  run: null,
  fingerprint: null,
  done: 0,
  total: 0,
  missing: 0,
  added: 0,
  addedRecords: 0,
  annotations: 0,
  updated: 0,
  failed: [],
  error: null,
});

// ---------- finding Zotero ----------

/** Paths on the reader's own disk, which the bundler must not try to trace. */
const join = (...parts: string[]) => path.join(/*turbopackIgnore: true*/ ...parts);

const DB = "zotero.sqlite";

/** String settings from Zotero's prefs.js (custom data folder, base folder of linked files). */
async function zoteroPrefs(): Promise<Record<string, string>> {
  const home = os.homedir();
  const root =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Zotero", "Profiles")
      : process.platform === "win32"
        ? join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Zotero", "Zotero", "Profiles")
        : join(home, ".zotero", "zotero");
  const prefs: Record<string, string> = {};
  for (const profile of await readdir(root).catch(() => [] as string[])) {
    const js = await readFile(join(root, profile, "prefs.js"), "utf8").catch(() => "");
    for (const m of js.matchAll(/^user_pref\("extensions\.zotero\.(dataDir|baseAttachmentPath)", (".*")\);$/gm)) {
      try {
        prefs[m[1]] = JSON.parse(m[2]) as string;
      } catch {
        /* not a plain string */
      }
    }
  }
  return prefs;
}

async function dataDir(state: State): Promise<{ dir: string; found: boolean }> {
  const fallback = join(os.homedir(), "Zotero");
  const candidates = state.dir ? [state.dir] : [(await zoteroPrefs()).dataDir, fallback].filter((d): d is string => !!d);
  const dir = candidates.find((d) => existsSync(join(d, DB)));
  return { dir: dir ?? candidates[0], found: !!dir };
}

// ---------- reading Zotero's database ----------

/** Changes whenever Zotero saves something or stores a new file. */
async function fingerprint(dir: string): Promise<string> {
  const parts = await Promise.all(
    [DB, `${DB}-wal`, "storage"].map((f) =>
      stat(/*turbopackIgnore: true*/ join(dir, f)).then(
        (s) => `${s.mtimeMs}:${s.size}`,
        () => "-",
      ),
    ),
  );
  return [dir, ...parts].join("|");
}

/** Zotero locks its database while it runs, so a copy is read instead (with the changes still in the WAL file). */
async function withDatabaseCopy<T>(dir: string, read: (file: string) => T): Promise<T> {
  const tmp = await mkdtemp(join(os.tmpdir(), "eclipse-zotero-"));
  try {
    const copy = join(tmp, DB);
    for (let attempt = 0; ; attempt++) {
      const before = await fingerprint(dir);
      await copyFile(join(dir, DB), copy, constants.COPYFILE_FICLONE);
      await rm(`${copy}-wal`, { force: true });
      const wal = join(dir, `${DB}-wal`);
      if (existsSync(wal)) await copyFile(wal, `${copy}-wal`, constants.COPYFILE_FICLONE);
      if (before === (await fingerprint(dir))) break;
      // Zotero was writing meanwhile: the two files may not belong together.
      if (attempt === 4) throw new Error("Zotero가 저장하는 중이라 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      await new Promise((r) => setTimeout(r, 500));
    }
    return read(copy);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

interface AttachmentRow {
  id: number;
  key: string;
  path: string | null;
  itemId: number;
}

const plain = (s: string) => s.replace(/<\/?(?:i|b|em|strong|sub|sup|span)\b[^>]*>/gi, "").replace(/\s+/g, " ").trim();
const isoDate = (sql: string) => {
  const d = new Date(`${sql.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};
const pageOf = (position: string) => {
  try {
    return (JSON.parse(position) as { pageIndex: number }).pageIndex + 1;
  } catch {
    return 0;
  }
};
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => void (m.get(k)?.push(v) ?? m.set(k, [v]));

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** A Zotero note (HTML) as plain text. */
const noteText = (html: string) =>
  html
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<br\b[^>]*>|<\/(?:p|div|h\d|li|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|(\w+));/g, (m, n?: string, name?: string) => (n ? String.fromCodePoint(Number(n)) : (ENTITIES[name ?? ""] ?? m)))
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Every item of "My Library". `missing`: how many have a PDF that isn't on this computer. */
function readItems(dbFile: string, dir: string, linkedBase: string | undefined): { items: ZoteroItem[]; missing: number } {
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!sqlite) throw new Error("Zotero 연동에는 Node.js 22.13 이상이 필요해요 (권장: 24).");
  const db = new sqlite.DatabaseSync(dbFile);
  try {
    const all = <T>(sql: string) => db.prepare(sql).all() as unknown as T[];
    const kept = `i.libraryID IN (SELECT libraryID FROM libraries WHERE type = 'user') AND i.itemID NOT IN (SELECT itemID FROM deletedItems)`;
    const entries = all<{ id: number; key: string; added: string; type: string }>(`
      SELECT i.itemID AS id, i.key AS key, i.dateAdded AS added, t.typeName AS type
      FROM items i JOIN itemTypes t ON t.itemTypeID = i.itemTypeID LEFT JOIN itemAttachments a ON a.itemID = i.itemID
      WHERE ${kept} AND t.typeName NOT IN ('note', 'annotation')
        AND (a.itemID IS NULL OR (a.parentItemID IS NULL AND a.contentType = 'application/pdf'))
      ORDER BY i.itemID`);

    const pdfs = new Map<number, AttachmentRow[]>();
    for (const r of all<AttachmentRow>(`
      SELECT a.itemID AS id, i.key AS key, a.path AS path, coalesce(a.parentItemID, a.itemID) AS itemId
      FROM itemAttachments a JOIN items i ON i.itemID = a.itemID WHERE a.contentType = 'application/pdf' AND ${kept} ORDER BY a.itemID`))
      push(pdfs, r.itemId, r);

    const fields = new Map<number, Record<string, string>>();
    for (const r of all<{ id: number; name: string; value: string }>(`
      SELECT d.itemID AS id, f.fieldName AS name, v.value AS value
      FROM itemData d JOIN fields f ON f.fieldID = d.fieldID JOIN itemDataValues v ON v.valueID = d.valueID ORDER BY d.itemID, f.fieldName`))
      fields.set(r.id, { ...fields.get(r.id), [r.name]: String(r.value) });

    const creators = new Map<number, ZoteroRecord["creators"]>();
    for (const r of all<{ id: number; type: string; first: string | null; last: string | null }>(`
      SELECT ic.itemID AS id, t.creatorType AS type, c.firstName AS first, c.lastName AS last
      FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID JOIN creatorTypes t ON t.creatorTypeID = ic.creatorTypeID
      ORDER BY ic.itemID, ic.orderIndex`))
      push(creators, r.id, { type: r.type, first: r.first ?? "", last: r.last ?? "" });

    // Type 1 tags were added automatically by the site the item came from; only your own become tags here.
    const tags = new Map<number, ZoteroRecord["tags"]>();
    for (const r of all<{ id: number; name: string; type: number }>(`
      SELECT it.itemID AS id, t.name AS name, it.type AS type FROM itemTags it JOIN tags t ON t.tagID = it.tagID ORDER BY t.name`))
      push(tags, r.id, { name: r.name.trim(), auto: r.type === 1 });

    const notes = new Map<number, ZoteroRecord["notes"]>();
    for (const r of all<{ id: number; key: string; html: string | null }>(`
      SELECT n.parentItemID AS id, i.key AS key, n.note AS html FROM itemNotes n JOIN items i ON i.itemID = n.itemID
      WHERE n.parentItemID IS NOT NULL AND ${kept} ORDER BY n.itemID`))
      push(notes, r.id, { key: r.key, text: noteText(r.html ?? ""), html: r.html ?? "" });

    const tables = new Set(all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((t) => t.name));
    const annotations = new Map<number, ZoteroAnnotation[]>(); // by PDF attachment
    if (tables.has("itemAnnotations"))
      for (const r of all<{ [K in keyof ZoteroAnnotation]: ZoteroAnnotation[K] | null } & { pdf: number }>(`
        SELECT n.parentItemID AS pdf, i.key AS key, n.type AS type, n.text AS text, n.comment AS comment, n.color AS color,
               i.dateAdded AS addedAt, n.position AS position
        FROM itemAnnotations n JOIN items i ON i.itemID = n.itemID WHERE ${kept} ORDER BY n.sortIndex`))
        push(annotations, r.pdf, {
          key: r.key!,
          type: r.type!,
          text: r.text ?? "",
          comment: r.comment ?? "",
          color: r.color ?? "",
          addedAt: isoDate(r.addedAt!),
          position: r.position!,
        });

    const collections = new Map(
      all<{ id: number; parent: number | null; name: string }>(`
        SELECT collectionID AS id, parentCollectionID AS parent, collectionName AS name FROM collections
        ${tables.has("deletedCollections") ? "WHERE collectionID NOT IN (SELECT collectionID FROM deletedCollections)" : ""}`).map((c) => [c.id, c]),
    );
    const folderOf = (id: number) => {
      const names: string[] = [];
      for (let c = collections.get(id); c; c = c.parent == null ? undefined : collections.get(c.parent)) names.unshift(c.name.replace(/\//g, "-"));
      return cleanFolder(names.join("/"));
    };
    const size = new Map<string, number>();
    const folders = new Map<number, string[]>();
    for (const m of all<{ id: number; collection: number }>(`SELECT itemID AS id, collectionID AS collection FROM collectionItems`)) {
      const f = folderOf(m.collection);
      if (!f) continue;
      size.set(f, (size.get(f) ?? 0) + 1);
      push(folders, m.id, f);
    }
    // A paper has one folder here: the most specific collection (deepest, then the one with fewest items).
    const depth = (f: string) => f.split("/").length;
    for (const list of folders.values()) list.sort((a, b) => depth(b) - depth(a) || size.get(a)! - size.get(b)! || a.localeCompare(b));

    const fileOf = (a: AttachmentRow): string | null => {
      if (!a.path) return null;
      if (a.path.startsWith("storage:")) return join(dir, "storage", a.key, path.basename(a.path.slice("storage:".length)));
      if (a.path.startsWith("attachments:")) return linkedBase ? join(linkedBase, a.path.slice("attachments:".length)) : null;
      return path.isAbsolute(a.path) ? a.path : null;
    };

    let missing = 0;
    const items = entries.map((e): ZoteroItem => {
      // Its first PDF on this computer, like Zotero opens (later ones are usually supplements).
      const own = pdfs.get(e.id) ?? [];
      const pdf = own.map((a) => ({ id: a.id, file: fileOf(a) })).find((a) => a.file && existsSync(/*turbopackIgnore: true*/ a.file));
      if (own.length && !pdf) missing++;
      const f = fields.get(e.id) ?? {};
      const standalone = e.type === "attachment";
      const people = creators.get(e.id) ?? [];
      const names = people.filter((c) => c.type === "author").map((c) => `${c.first} ${c.last}`.trim());
      const url = /^https?:\/\//i.test(f.url ?? "") ? f.url : null;
      // arXiv's own DOIs say nothing the arXiv link doesn't; keep `doi` for the published version.
      const doi = cleanDoi(f.DOI ?? "");
      const arxivDoi = /^10\.48550\/arxiv\./i.test(doi) ? arxivIdOf(doi.slice("10.48550/arxiv.".length)) : null;
      const arxiv = arxivDoi ?? /(?:arxiv:|_eprint:)\s*(\d{4}\.\d{4,5})/i.exec(`${f.archiveID ?? ""}\n${f.extra ?? ""}`)?.[1] ?? null;
      const year = Number(/^\d{4}/.exec(f.date ?? "")?.[0]);
      const inFolders = folders.get(e.id) ?? [];
      const allTags = tags.get(e.id) ?? [];
      const marks = pdf ? (annotations.get(pdf.id) ?? []) : own.flatMap((a) => annotations.get(a.id) ?? []);
      return {
        key: e.key,
        file: pdf?.file ?? null,
        fileName: path.basename(pdf?.file ?? own[0]?.path?.replace(/^\w+:/, "") ?? ""),
        // A PDF without an item of its own only has a file name; Eclipse finds the title when it is opened.
        title: standalone ? "" : plain(f.title ?? "").slice(0, 300),
        authors: (names.length > 3 ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}명` : names.join(", ")).slice(0, 500),
        year: year > 0 ? year : null,
        doi: !arxivDoi && isDoi(doi) ? doi : null,
        source: url && (!arxivDoi || arxivIdOf(url)) ? url : arxiv ? `https://arxiv.org/abs/${arxiv}` : url,
        addedAt: isoDate(e.added),
        folder: inFolders[0] ?? null,
        folders: inFolders,
        tags: [...new Set(allTags.filter((t) => !t.auto).map((t) => t.name.slice(0, 40)))].slice(0, 30),
        annotations: marks,
        record: {
          key: e.key,
          type: e.type,
          addedAt: isoDate(e.added),
          fields: f,
          creators: people,
          tags: allTags,
          collections: inFolders,
          notes: notes.get(e.id) ?? [],
          annotations: marks.map((m) => ({ key: m.key, page: pageOf(m.position), color: m.color, text: m.text, comment: m.comment })),
        },
      };
    });
    return { items, missing };
  } finally {
    db.close();
  }
}

// ---------- syncing ----------

const detailsOf = (i: ZoteroItem): Details => ({ title: i.title, authors: i.authors, year: i.year, doi: i.doi, folder: i.folder, tags: i.tags });

/** What to change in Eclipse: only details that changed in Zotero and that you haven't changed here. */
function changes(paper: PaperMeta, seen: Details, now: ZoteroItem): Partial<PaperMeta> {
  const patch: Partial<PaperMeta> = {};
  if (now.title && now.title !== seen.title && (paper.title === seen.title || !seen.title) && paper.titleSource !== "user") {
    patch.title = now.title;
    patch.titleSource = "zotero";
  }
  if (!paper.source && now.source) patch.source = now.source;
  const theirs = <T>(mine: T | null | undefined, old: T | null) => !mine || mine === old;
  if (now.authors !== seen.authors && theirs(paper.authors, seen.authors)) patch.authors = now.authors;
  if (now.year !== seen.year && theirs(paper.year, seen.year)) patch.year = now.year;
  if (now.doi !== seen.doi && theirs(paper.doi, seen.doi)) patch.doi = now.doi ?? undefined;
  if (now.folder !== seen.folder && (paper.folder ?? null) === seen.folder) patch.folder = now.folder;
  const added = now.tags.filter((t) => !seen.tags.includes(t) && !paper.tags?.includes(t));
  const removed = seen.tags.filter((t) => !now.tags.includes(t) && paper.tags?.includes(t));
  if (added.length || removed.length) patch.tags = [...(paper.tags ?? []).filter((t) => !removed.includes(t)), ...added];
  return patch;
}

/** A paper that was already in Eclipse keeps its details; Zotero only fills in what is empty or a guess. */
function fillIn(paper: PaperMeta, z: ZoteroItem): Partial<PaperMeta> {
  const patch: Partial<PaperMeta> = {};
  const guessed = !paper.titleSource || paper.titleSource === "file" || paper.titleSource === "page";
  if (z.title && guessed && (paper.titleSource === "page" || isPlaceholderTitle(paper.title, paper.fileName)))
    Object.assign(patch, { title: z.title, titleSource: "zotero" });
  if (!paper.authors && z.authors) patch.authors = z.authors;
  if (!paper.year && z.year) patch.year = z.year;
  if (!paper.doi && z.doi) patch.doi = z.doi;
  if (!paper.folder && z.folder) patch.folder = z.folder;
  const tags = z.tags.filter((t) => !paper.tags?.includes(t));
  if (tags.length) patch.tags = [...(paper.tags ?? []), ...tags];
  return patch;
}

async function importItem(z: ZoteroItem): Promise<{ paper: PaperMeta; isNew: boolean }> {
  const details = { arxiv: arxivIdOf(z.source), doi: z.doi, title: z.title };
  const known: Partial<PaperMeta> = { addedAt: z.addedAt, folder: z.folder, tags: z.tags };
  if (z.title) Object.assign(known, { title: z.title, titleSource: "zotero" });
  // Left out when empty, so the reader still looks them up.
  if (z.authors) known.authors = z.authors;
  if (z.year) known.year = z.year;
  if (z.doi) known.doi = z.doi;

  const pdf = z.file ? await readFile(z.file) : null;
  const { fileName } = z;
  let same = pdf ? await findDuplicate(pdf, fileName, z.source) : null;
  if (!same) {
    // With a PDF of its own, only a paper still waiting for one counts as the same.
    const alike = await findByDetails(details);
    if (alike && (!pdf || alike.noPdf)) same = alike;
  }
  if (same) {
    if (pdf && same.noPdf) same = (await attachPdf(same.id, pdf, fileName, z.file!)) ?? same;
    const patch = fillIn(same, z);
    return { paper: Object.keys(patch).length ? ((await updatePaper(same.id, patch)) ?? same) : same, isNew: false };
  }
  return {
    paper: pdf ? await addPaper(pdf, fileName, z.source, { known, file: z.file! }) : await addRecord(z.title || fileName.replace(/\.pdf$/i, "") || "(제목 없음)", z.source, known),
    isNew: true,
  };
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** Saves everything Zotero has about a paper, and puts new highlights, drawings and notes of yours in place. */
async function keepRecord(paper: PaperMeta, z: ZoteroItem, link: Link) {
  const print = sha256(JSON.stringify(z.record));
  if (link.record !== print) {
    // Usually one record; more when the same paper was in Zotero twice.
    const saved = await readDoc<ZoteroRecord[]>(paper.id, "zotero", []);
    const at = saved.findIndex((r) => r.key === z.key);
    await saveDoc(paper.id, "zotero", at < 0 ? [...saved, z.record] : saved.with(at, z.record));
    link.record = print;
  }

  const done = new Set(link.done);
  // "Comment: …" notes are arXiv's, added by Zotero itself; they stay in the record.
  const notes = z.record.notes.filter((n) => !done.has(n.key) && n.text && !/^Comment:/.test(n.text));
  if (notes.length) {
    const mine = (await readDoc<{ text?: string } | null>(paper.id, "note", null))?.text?.trim();
    const text = [mine, ...notes.map((n) => n.text)].filter(Boolean).join("\n\n");
    await saveDoc(paper.id, "note", { text, updatedAt: new Date().toISOString() });
    for (const n of notes) done.add(n.key);
  }

  const marks = z.annotations.filter((a) => !done.has(a.key));
  if (marks.length && z.file && !paper.noPdf) {
    const pdf = await readFile(z.file);
    // Positions only fit the very same file (the paper here may be another version of it).
    if (sha256(pdf) === (paper.sha256 ?? sha256(await readPdf(paper.id)))) {
      const { highlights, strokes } = await convertAnnotations(pdf, marks);
      if (highlights.length) await saveDoc(paper.id, "highlights", [...((await readDoc<unknown[] | null>(paper.id, "highlights", null)) ?? []), ...highlights]);
      if (strokes.length) await saveDoc(paper.id, "drawings", [...((await readDoc<unknown[] | null>(paper.id, "drawings", null)) ?? []), ...strokes]);
      live.annotations += marks.length;
    }
    for (const a of marks) done.add(a.key);
  }
  if (done.size) link.done = [...done];
}

async function run(force: boolean) {
  Object.assign(live, { done: 0, total: 0, added: 0, addedRecords: 0, annotations: 0, updated: 0, failed: [] });
  const state = await readState();
  if (!state.enabled) return;
  const { dir, found } = await dataDir(state);
  if (!found) throw new Error(`Zotero 데이터 폴더를 찾지 못했어요 (${dir}).`);
  const print = await fingerprint(dir);
  if (!force && print === live.fingerprint) return;

  const linkedBase = (await zoteroPrefs()).baseAttachmentPath;
  const { items, missing } = await withDatabaseCopy(dir, (db) => readItems(db, dir, linkedBase));
  const papers = new Map((await listPapers()).map((p) => [p.id, p]));
  live.missing = missing;
  const failed = (z: ZoteroItem, e: unknown) => live.failed.push(`${z.title || z.fileName || z.key}: ${(e as Error).message}`);

  const fresh: ZoteroItem[] = [];
  for (const z of items) {
    const link = state.links[z.key];
    if (!link) {
      fresh.push(z);
      continue;
    }
    // Stay in the folder it is in while that is still one of its (equally deep) collections.
    const was = link.seen.folder;
    if (was && z.folder && z.folders.includes(was) && was.split("/").length === z.folder.split("/").length) z.folder = was;
    let paper = papers.get(link.paperId);
    if (paper) {
      try {
        const patch = changes(paper, link.seen, z);
        const filled = paper.noPdf && z.file ? await attachPdf(paper.id, await readFile(z.file), z.fileName, z.file) : null;
        const patched = Object.keys(patch).length ? await updatePaper(paper.id, patch) : null;
        if (filled || patched) live.updated++;
        paper = patched ?? filled ?? paper;
        await keepRecord(paper, z, link);
      } catch (e) {
        failed(z, e);
      }
    }
    link.seen = detailsOf(z);
  }

  // Papers with a PDF first: the same paper saved again without one then joins it.
  fresh.sort((a, b) => Number(!a.file) - Number(!b.file));
  live.total = fresh.length;
  for (const [i, z] of fresh.entries()) {
    try {
      const { paper, isNew } = await importItem(z);
      const link: Link = { paperId: paper.id, seen: detailsOf(z) };
      state.links[z.key] = link;
      if (isNew) live.added++;
      if (isNew && paper.noPdf) live.addedRecords++;
      await keepRecord(paper, z, link);
    } catch (e) {
      failed(z, e);
    }
    live.done = i + 1;
    // Saved along the way: an import cut short continues where it stopped.
    if (i % 50 === 49) await saveState(state);
  }
  state.lastSync = new Date().toISOString();
  await saveState(state);
  live.fingerprint = print;
}

/** Starts a sync in the background unless one is running. Without `force`, only when Zotero changed. */
export function startSync(force = false) {
  live.run ??= run(force)
    .then(
      () => void (live.error = null),
      (e: Error) => {
        console.error("[Eclipse] Zotero sync failed:", e);
        live.error = e.message;
      },
    )
    .finally(() => (live.run = null));
}

export async function zoteroStatus(): Promise<ZoteroStatus> {
  const state = await readState();
  const { dir, found } = await dataDir(state);
  const ids = new Set((await listPapers()).map((p) => p.id));
  const { done, total, missing, added, addedRecords, annotations, updated, failed, error } = live;
  return {
    found,
    dir,
    enabled: state.enabled,
    running: !!live.run,
    done,
    total,
    linked: new Set(Object.values(state.links).map((l) => l.paperId).filter((id) => ids.has(id))).size,
    missing,
    lastSync: state.lastSync,
    added,
    addedRecords,
    annotations,
    updated,
    failed,
    error,
  };
}

/** `dir`: Zotero's data folder, when it isn't where Zotero's own settings say. */
export async function connectZotero(dir?: string) {
  await live.run;
  const state = await readState();
  const typed = dir?.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  if (typed) state.dir = path.resolve(/*turbopackIgnore: true*/ typed);
  const at = await dataDir(state);
  if (!at.found) throw new Error(`이 폴더에 Zotero 데이터(${DB})가 없어요: ${at.dir}`);
  await saveState({ ...state, enabled: true });
  startSync(true);
}

/** Papers already imported stay. Connecting again also brings back papers you deleted in Eclipse. */
export async function disconnectZotero() {
  await live.run;
  const state = await readState();
  const ids = new Set((await listPapers()).map((p) => p.id));
  state.links = Object.fromEntries(Object.entries(state.links).filter(([, l]) => ids.has(l.paperId)));
  await saveState({ ...state, enabled: false });
  live.fingerprint = null;
  live.error = null;
}
