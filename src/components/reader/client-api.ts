"use client";

import type {
  AiRequest,
  ChatMessage,
  ConnectState,
  ExplanationEntry,
  PaperLookup,
  PaperMeta,
  Provider,
  ReferenceList,
  XStatus,
  ZoteroStatus,
} from "@/lib/reader/types";

export type DocKind = "highlights" | "references" | "keywords" | "tldr" | "refsummaries" | "autohl" | "note" | "drawings" | "related" | "chats" | "zotero";

/** Lists that several devices change at the same time (see useSharedList). */
export type ListKind = "highlights" | "drawings";

/** A paper's BibTeX as the API returns it. */
export interface BibEntry {
  bibtex: string; // what to copy: your edit, else the styled entry
  styled: string;
  original: string | null;
  edited: boolean;
  source: "dblp" | "doi" | "arxiv" | "semanticscholar" | "metadata";
  kind: "conference" | "journal" | "arxiv" | "openreview" | "web";
  doi: string | null;
  complete?: boolean;
}

/** A computer that fell asleep doesn't refuse a request, it just never answers: give up after this many ms. */
const ASLEEP = 12_000;

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new HttpError(body?.error ?? `HTTP ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  listPapers: () => fetch("/api/papers", { cache: "no-store" }).then((r) => json<PaperMeta[]>(r)),
  citations: () =>
    fetch("/api/papers/citations", { cache: "no-store" }).then((r) =>
      json<{ counts: Record<string, number | null>; remaining: number }>(r),
    ),
  bibtex: (id: string, refresh = false) =>
    fetch(`/api/papers/${id}/bibtex${refresh ? "?refresh=1" : ""}`, { cache: "no-store" }).then((r) => json<BibEntry>(r)),
  searchText: (q: string) =>
    fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: "no-store" }).then((r) =>
      json<{ hits: { id: string; page: number; count: number; snippet: string }[] }>(r),
    ),
  exportBib: (ids: string[]) =>
    fetch("/api/bib", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }).then((r) => json<{ bib: string; count: number; missing: number; libraryFile: string }>(r)),
  saveBibtex: (id: string, bibtex: string | null) =>
    fetch(`/api/papers/${id}/bibtex`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bibtex }),
    }).then((r) => json<BibEntry>(r)),
  getPaper: (id: string) => fetch(`/api/papers/${id}`, { cache: "no-store" }).then((r) => json<PaperMeta>(r)),
  uploadPaper: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return fetch("/api/papers", { method: "POST", body: form }).then((r) => json<PaperMeta>(r));
  },
  importUrl: (url: string) =>
    fetch("/api/papers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    }).then((r) => json<PaperMeta>(r)),
  updatePaper: (id: string, patch: Partial<PaperMeta>) =>
    fetch(`/api/papers/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<PaperMeta>(r)),
  deletePaper: async (id: string) => {
    const r = await fetch(`/api/papers/${id}`, { method: "DELETE" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  },
  /** Adds the PDF of a paper that only has its details: your file, or an open copy found online. */
  attachPdf: (id: string, file?: File) => {
    const form = new FormData();
    if (file) form.append("file", file);
    return fetch(`/api/papers/${id}/pdf`, { method: "POST", body: file ? form : undefined }).then((r) => json<PaperMeta>(r));
  },
  pdfUrl: (id: string) => `/api/papers/${id}/pdf`,
  getData: {
    text: (id: string) => fetch(`/api/papers/${id}/data?kind=text`, { cache: "no-store" }).then((r) => json<string[]>(r)),
    summary: (id: string) =>
      fetch(`/api/papers/${id}/data?kind=summary`, { cache: "no-store" }).then((r) => json<{ summary: string | null }>(r)),
    chat: (id: string) => fetch(`/api/papers/${id}/data?kind=chat`, { cache: "no-store" }).then((r) => json<ChatMessage[]>(r)),
    explanations: (id: string) =>
      fetch(`/api/papers/${id}/data?kind=explanations`, { cache: "no-store" }).then((r) => json<ExplanationEntry[]>(r)),
    translations: (id: string) =>
      fetch(`/api/papers/${id}/data?kind=translations`, { cache: "no-store" }).then((r) =>
        json<Record<string, string>>(r),
      ),
  },
  putData: async (id: string, kind: "text" | "summary" | "chat" | "explanations" | "translations", body: unknown) => {
    const r = await fetch(`/api/papers/${id}/data?kind=${kind}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  },
  getDoc: <T>(id: string, kind: DocKind) =>
    fetch(`/api/papers/${id}/data?kind=${kind}`, { cache: "no-store" }).then((r) => json<T | null>(r)),
  /** `over`: only replace this version of the document (else error 409). Returns the new version. */
  putDoc: async (id: string, kind: DocKind, body: unknown, over?: string | null) => {
    const r = await fetch(`/api/papers/${id}/data?kind=${kind}`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...(over ? { "if-match": over } : {}) },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new HttpError(`HTTP ${r.status}`, r.status);
    return r.headers.get("etag");
  },
  /** The document with its version; null while it is still `version`. */
  getDocSince: async <T>(id: string, kind: DocKind, version: string | null): Promise<{ value: T | null; version: string | null } | null> => {
    const r = await fetch(`/api/papers/${id}/data?kind=${kind}`, { cache: "no-store", headers: version ? { "if-none-match": version } : {}, signal: AbortSignal.timeout(ASLEEP) });
    if (r.status === 304) return null;
    return { value: await json<T | null>(r), version: r.headers.get("etag") };
  },
  changeList: async (id: string, kind: ListKind, change: { put: { id: string }[]; remove: string[] }) => {
    const r = await fetch(`/api/papers/${id}/data?kind=${kind}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(change),
      signal: AbortSignal.timeout(ASLEEP),
    });
    if (!r.ok) throw new HttpError(`HTTP ${r.status}`, r.status);
    return { before: r.headers.get("x-version-before"), after: r.headers.get("etag") };
  },
  references: (id: string, refresh = false) =>
    fetch(`/api/papers/${id}/references${refresh ? "?refresh=1" : ""}`, { cache: "no-store" }).then((r) =>
      json<ReferenceList>(r),
    ),
  lookup: (q: { arxiv?: string | null; doi?: string | null; title?: string | null }) => {
    const sp = new URLSearchParams();
    if (q.arxiv) sp.set("arxiv", q.arxiv);
    if (q.doi) sp.set("doi", q.doi);
    if (q.title) sp.set("title", q.title);
    return fetch(`/api/lookup?${sp}`).then((r) => json<PaperLookup>(r));
  },
  folders: () => fetch("/api/folders", { cache: "no-store" }).then((r) => json<string[]>(r)),
  folderAction: (action: "create" | "rename" | "delete", path: string, to?: string) =>
    fetch("/api/folders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, path, to }),
    }).then((r) => json<string[]>(r)),
  zotero: () => fetch("/api/zotero", { cache: "no-store" }).then((r) => json<ZoteroStatus>(r)),
  zoteroAction: (action: "connect" | "disconnect" | "sync", extra: { dir?: string; force?: boolean } = {}) =>
    fetch("/api/zotero", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    }).then((r) => json<ZoteroStatus>(r)),
  x: () => fetch("/api/x", { cache: "no-store" }).then((r) => json<XStatus>(r)),
  xAction: (action: "disconnect" | "sync", force = false) =>
    fetch("/api/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, force }),
    }).then((r) => json<XStatus>(r)),
  /** The X page to approve access on. */
  xConnect: (clientId: string) =>
    fetch("/api/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "connect", clientId }),
    }).then((r) => json<{ url: string }>(r)),
  connect: (fresh = false) =>
    fetch(`/api/connect${fresh ? "?fresh=1" : ""}`, { cache: "no-store" }).then((r) => json<ConnectState>(r)),
  connectAction: (provider: Provider, action: "login" | "login-device" | "code" | "cancel" | "logout", code?: string) =>
    fetch("/api/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, action, code }),
    }).then((r) => json<ConnectState>(r)),
};

/** Streams an AI answer; calls onText with the accumulated text. Resolves with the full text. */
// Chrome opens at most 6 connections to one host, and AI answers stream for minutes: page translation
// alone can run 8 at once, which left the library, folders and saving waiting in line. AI requests go to
// the same server under its other local name (127.0.0.1 ↔ localhost), a separate set of connections.
let aiOrigin: string | null | undefined;
function aiBase(): string {
  if (aiOrigin === undefined) {
    const { protocol, hostname, port } = window.location;
    const alt = hostname === "127.0.0.1" ? "localhost" : hostname === "localhost" ? "127.0.0.1" : null;
    aiOrigin = protocol === "http:" && alt ? `${protocol}//${alt}${port ? `:${port}` : ""}` : null;
  }
  return aiOrigin ?? "";
}

// Long background jobs (page translation, summaries, keywords, auto highlights) share 5 of those 6
// connections, so an explanation or a chat answer can always start right away.
const BACKGROUND: ReadonlySet<AiRequest["task"]> = new Set(["translate-page", "summary", "keywords", "tldr", "auto-highlight", "ref-summary"]);
const BACKGROUND_SLOTS = 5;
let backgroundRunning = 0;
const backgroundQueue: (() => void)[] = [];

async function backgroundSlot(signal?: AbortSignal): Promise<() => void> {
  if (backgroundRunning >= BACKGROUND_SLOTS) {
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        const i = backgroundQueue.indexOf(go);
        if (i >= 0) backgroundQueue.splice(i, 1);
        reject(new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
      backgroundQueue.push(go);
    });
  }
  backgroundRunning++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    backgroundRunning--;
    backgroundQueue.shift()?.();
  };
}

async function postAi(req: AiRequest, signal?: AbortSignal): Promise<Response> {
  const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal };
  const base = aiBase();
  if (base) {
    try {
      return await fetch(`${base}/api/ai`, init);
    } catch (e) {
      if (signal?.aborted) throw e;
      aiOrigin = null; // the other name doesn't reach the server here: use this page's own
    }
  }
  return fetch("/api/ai", init);
}

export async function streamAi(req: AiRequest, onText: (full: string) => void, signal?: AbortSignal): Promise<string> {
  const release = BACKGROUND.has(req.task) ? await backgroundSlot(signal) : () => undefined;
  try {
    return await readAi(await postAi(req, signal), onText);
  } finally {
    release();
  }
}

async function readAi(res: Response, onText: (full: string) => void): Promise<string> {
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let full = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    full += decoder.decode(value, { stream: true });
    onText(full);
  }
  full += decoder.decode();
  onText(full);
  if (full.includes("\n\n[오류] ") && full.trim().startsWith("[오류]")) throw new Error(full.replace("[오류] ", "").trim());
  return full;
}
