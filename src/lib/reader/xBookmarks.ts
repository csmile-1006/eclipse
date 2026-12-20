import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { importFromUrl } from "./importPaper";
import { listPapers, readCache, saveCache, updatePaper } from "./storage";
import type { XStatus } from "./types";
import { arxivIn, quotedBy, snippet, type XPost, X_TAG } from "./xPost";

/**
 * Papers from your X bookmarks: reads the bookmarks with X's official API (your own developer app, sign-in
 * with OAuth 2.0 + PKCE, read-only), finds arXiv papers in them and adds those to the library.
 * X charges per post read, so every post is read once: a later check stops at the first page it already knows.
 */

const API = "https://api.x.com";
const SCOPES = "bookmark.read tweet.read users.read offline.access";
/** Coming back to the library looks for new bookmarks at most this often. */
const CHECK_EVERY = 15 * 60_000;
const MAX_TRIES = 5;
/** arXiv asks automated downloads to wait 3 seconds in between. */
const ARXIV_PAUSE = 3000;

interface SeenPost {
  /** Start of the text, to recognise the post by. */
  text: string;
  at: string | null;
  arxiv: string[];
}

interface FoundPaper {
  /** The paper it became; papers you delete later don't come back. */
  paperId?: string;
  tries?: number;
  error?: string;
}

interface State {
  user: { id: string; username: string } | null;
  /** All older bookmarks have been read once; from then on only new ones are. */
  complete: boolean;
  lastSync: string | null;
  posts: Record<string, SeenPost>;
  papers: Record<string, FoundPaper>;
}

const EMPTY: State = { user: null, complete: false, lastSync: null, posts: {}, papers: {} };
const readState = async (): Promise<State> => ({ ...structuredClone(EMPTY), ...(await readCache<Partial<State>>("x", {})) });
const saveState = (s: State) => saveCache("x", s);

interface Live {
  run: Promise<void> | null;
  checkedAt: number;
  phase: "bookmarks" | "papers";
  read: number;
  done: number;
  total: number;
  added: number;
  filled: number;
  failed: string[];
  error: string | null;
  /** X's older field names ("tweet.fields") are the ones that work. */
  oldFields: boolean;
  /** Set to end a running sync early; it goes on from there next time. */
  stop: boolean;
  login: { state: string; verifier: string; clientId: string; redirect: string; at: number } | null;
}
const holder = globalThis as typeof globalThis & { __eclipseX?: Live };
const live: Live = (holder.__eclipseX ??= {
  run: null,
  checkedAt: 0,
  phase: "bookmarks",
  read: 0,
  done: 0,
  total: 0,
  added: 0,
  filled: 0,
  failed: [],
  error: null,
  oldFields: false,
  stop: false,
  login: null,
});

async function stopSync() {
  live.stop = true;
  await live.run;
  live.stop = false;
}

// ---------- sign-in ----------

/** Kept outside the library, which people copy to cloud drives, and readable by you alone. */
const authFile = () => path.join(/*turbopackIgnore: true*/ os.homedir(), ".config", "eclipse", "x.json");

interface Auth {
  clientId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  userId?: string;
}

async function readAuth(): Promise<Auth | null> {
  try {
    return JSON.parse(await readFile(authFile(), "utf8")) as Auth;
  } catch {
    return null;
  }
}

async function saveAuth(auth: Auth) {
  const file = authFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.tmp`, JSON.stringify(auth, null, 2), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

class XError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function problem(res: Response): Promise<XError> {
  const body = (await res.json().catch(() => null)) as { type?: string; title?: string; detail?: string; error_description?: string } | null;
  const kind = `${body?.type ?? ""} ${body?.title ?? ""}`;
  if (res.status === 402 || /credits-?depleted/i.test(kind)) return new XError("X API 크레딧이 없어요. console.x.com에서 충전한 뒤 다시 시도해 주세요.", 402);
  if (/spend-?cap|usage-?cap/i.test(kind)) return new XError("X API 사용 한도에 닿았어요. console.x.com에서 한도를 확인해 주세요.", res.status);
  if (res.status === 429) return new XError("X가 잠시 요청을 제한했어요. 조금 뒤 다시 시도해 주세요.", 429);
  return new XError(`X가 요청을 거절했어요 (${res.status}${body?.detail || body?.error_description || body?.title ? `: ${body.detail ?? body.error_description ?? body.title}` : ""})`, res.status);
}

const ask = (url: string, init?: RequestInit) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new XError("X에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.", 0);
  });

async function requestToken(clientId: string, params: Record<string, string>, old?: Auth): Promise<Auth> {
  const res = await ask(`${API}/2/oauth2/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, ...params }) });
  if (!res.ok) throw await problem(res);
  const t = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  return {
    clientId,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? old?.refreshToken ?? null,
    expiresAt: Date.now() + (t.expires_in ?? 7200) * 1000,
    userId: old?.userId,
  };
}

async function renew(auth: Auth): Promise<Auth> {
  const expired = () => new XError("X 로그인이 만료됐어요. 설정 → X 북마크 연동에서 다시 연결해 주세요.", 401);
  if (!auth.refreshToken) throw expired();
  try {
    // Each refresh token works once: the new one is saved before anything else happens.
    const next = await requestToken(auth.clientId, { grant_type: "refresh_token", refresh_token: auth.refreshToken }, auth);
    await saveAuth(next);
    return next;
  } catch (e) {
    if (e instanceof XError && (e.status === 400 || e.status === 401)) {
      await rm(authFile(), { force: true });
      throw expired();
    }
    throw e;
  }
}

/** Where X sends you back to. X accepts 127.0.0.1 but not "localhost". */
export const callbackUrl = (port: string) => `http://127.0.0.1:${port || "80"}/api/x/callback`;

/** The X page to approve access on. */
export function beginLogin(clientId: string, port: string): string {
  const id = clientId.trim();
  if (!/^[\w=-]{10,200}$/.test(id)) throw new Error("Client ID 형식이 아니에요. X 개발자 콘솔의 OAuth 2.0 Client ID를 붙여넣어 주세요.");
  const verifier = randomBytes(48).toString("base64url");
  const login = { state: randomBytes(24).toString("base64url"), verifier, clientId: id, redirect: callbackUrl(port), at: Date.now() };
  live.login = login;
  return `https://x.com/i/oauth2/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: id,
    redirect_uri: login.redirect,
    scope: SCOPES,
    state: login.state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  })}`;
}

export async function finishLogin(q: { code: string | null; state: string | null; error: string | null }) {
  const login = live.login;
  if (!login || q.state !== login.state || Date.now() - login.at > 15 * 60_000) throw new Error("연결 시간이 지났어요. 설정에서 다시 연결해 주세요.");
  live.login = null;
  if (q.error || !q.code) throw new Error(q.error === "access_denied" ? "X에서 연결을 허용하지 않았어요." : `X가 연결을 거절했어요 (${q.error ?? "코드 없음"})`);
  const auth = await requestToken(login.clientId, {
    grant_type: "authorization_code",
    code: q.code,
    redirect_uri: login.redirect,
    code_verifier: login.verifier,
  });
  await stopSync();
  await saveAuth(auth);
  startSync(true);
}

/** Papers stay, and so does the list of posts already read: connecting again doesn't pay for them twice. */
export async function disconnectX() {
  await stopSync();
  const auth = await readAuth();
  if (auth)
    await ask(`${API}/2/oauth2/revoke`, {
      method: "POST",
      body: new URLSearchParams({ client_id: auth.clientId, token: auth.refreshToken ?? auth.accessToken }),
    }).catch(() => undefined);
  await rm(authFile(), { force: true });
  live.error = null;
  live.checkedAt = 0;
}

// ---------- reading bookmarks ----------

interface XPage {
  data?: XPost[];
  meta?: { next_token?: string };
}

async function call<T>(where: string, params: Record<string, string> = {}): Promise<T> {
  let auth = await readAuth();
  if (!auth) throw new XError("X에 연결되어 있지 않아요.", 401);
  if (auth.expiresAt - Date.now() < 60_000) auth = await renew(auth);
  const get = (a: Auth) => ask(`${API}${where}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${a.accessToken}` } });
  let res = await get(auth);
  if (res.status === 401) res = await get(await renew(auth));
  if (!res.ok) throw await problem(res);
  return (await res.json()) as T;
}

/** X is renaming "tweet" to "post" in its API; its guides and its specification disagree on which to send. */
async function posts(where: string, params: Record<string, string>): Promise<XPage> {
  // `created_at` comes with every post that was asked for it, so without it the fields were ignored.
  const understood = (r: XPage) => !r.data?.length || r.data.some((p) => p.created_at);
  if (!live.oldFields) {
    try {
      const r = await call<XPage>(where, { ...params, "post.fields": "created_at,entities,note_post" });
      if (understood(r)) return r;
    } catch (e) {
      if (!(e instanceof XError) || e.status !== 400) throw e;
    }
  }
  const r = await call<XPage>(where, { ...params, "tweet.fields": "created_at,entities,note_tweet" });
  if (!understood(r)) throw new XError("X가 보낸 글에서 링크 정보를 읽지 못했어요. X API가 바뀌었을 수 있어요.", 0);
  live.oldFields = true;
  return r;
}

async function readBookmarks(state: State) {
  const auth = await readAuth();
  if (auth && (!auth.userId || !state.user)) {
    const { data: me } = await call<{ data: { id: string; username: string } }>("/2/users/me");
    // Another X account: its bookmarks have nothing to do with the ones read before.
    if (state.user && state.user.id !== me.id) Object.assign(state, structuredClone(EMPTY));
    state.user = { id: me.id, username: me.username };
    await saveState(state);
    await saveAuth({ ...((await readAuth()) ?? auth), userId: me.id });
  }
  const seenTokens = new Set<string>();
  let token: string | undefined;
  do {
    const page = await posts(`/2/users/${state.user!.id}/bookmarks`, {
      // Newest first. A routine check only needs the top of the list.
      max_results: state.complete && !token ? "10" : "100",
      ...(token ? { pagination_token: token } : {}),
    });
    const all = page.data ?? [];
    const reachedKnown = state.complete && all.length > 0 && !!state.posts[all[all.length - 1].id];
    const fresh = all.filter((p) => !state.posts[p.id]);
    const found = new Map(fresh.map((p) => [p.id, arxivIn(p)]));

    // "Great paper 👇" with the link in the quoted post.
    const quoting = fresh.filter((p) => !found.get(p.id)!.length && quotedBy(p).length);
    const quotedIds = [...new Set(quoting.flatMap(quotedBy))];
    const quoted = new Map<string, string[]>();
    for (let i = 0; i < quotedIds.length; i += 100)
      for (const q of (await posts("/2/tweets", { ids: quotedIds.slice(i, i + 100).join(",") })).data ?? []) quoted.set(q.id, arxivIn(q));
    for (const p of quoting) found.set(p.id, [...new Set(quotedBy(p).flatMap((id) => quoted.get(id) ?? []))]);

    for (const p of fresh) {
      const arxiv = found.get(p.id)!;
      state.posts[p.id] = { text: snippet(p), at: p.created_at ?? null, arxiv };
      for (const id of arxiv) state.papers[id] ??= {};
    }
    live.read += fresh.length;
    // Saved page by page: what was paid for isn't read again when something goes wrong later.
    await saveState(state);
    token = page.meta?.next_token;
    if (reachedKnown || (token && seenTokens.has(token))) break;
    if (token) seenTokens.add(token);
    if (live.stop) return;
  } while (token);
  state.complete = true;
  state.lastSync = new Date().toISOString();
  await saveState(state);
}

async function importPapers(state: State) {
  const waiting = Object.entries(state.papers).filter(([, p]) => !p.paperId && (p.tries ?? 0) < MAX_TRIES);
  live.phase = "papers";
  live.total = waiting.length;
  for (const [i, [arxiv, found]] of waiting.entries()) {
    if (live.stop) return;
    let downloaded = true;
    try {
      const { paper, outcome } = await importFromUrl(`https://arxiv.org/abs/${arxiv}`);
      state.papers[arxiv] = { paperId: paper.id };
      if (outcome === "added") {
        await updatePaper(paper.id, { tags: [...(paper.tags ?? []), X_TAG] });
        live.added++;
      } else if (outcome === "filled") live.filled++;
      else downloaded = false;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 403 || status === 429 || status === 503) throw new Error("arXiv가 잠시 내려받기를 제한했어요. 남은 논문은 다음에 이어서 가져와요.");
      found.tries = (found.tries ?? 0) + 1;
      found.error = (e as Error).message;
      live.failed.push(`arXiv:${arxiv} ${found.error}`);
    }
    live.done = i + 1;
    await saveState(state);
    if (downloaded && i < waiting.length - 1) await new Promise((r) => setTimeout(r, ARXIV_PAUSE));
  }
}

async function run() {
  Object.assign(live, { phase: "bookmarks", read: 0, done: 0, total: 0, added: 0, filled: 0, failed: [] });
  if (!(await readAuth())) return;
  live.checkedAt = Date.now();
  const state = await readState();
  // Papers found earlier are still worth fetching when X can't be read right now.
  const trouble = await readBookmarks(state).then(
    () => null,
    (e: Error) => e,
  );
  await importPapers(state);
  if (trouble) throw trouble;
}

/** Starts a sync in the background unless one is running or (without `force`) the last one was minutes ago. */
export function startSync(force = false) {
  if (!force && Date.now() - live.checkedAt < CHECK_EVERY) return;
  live.run ??= run()
    .then(
      () => void (live.error = null),
      (e: Error) => {
        console.error("[Eclipse] X bookmarks:", e.message);
        live.error = e.message;
      },
    )
    .finally(() => (live.run = null));
}

export async function xStatus(port: string): Promise<XStatus> {
  const [auth, state, papers] = await Promise.all([readAuth(), readState(), listPapers()]);
  const ids = new Set(papers.map((p) => p.id));
  const { phase, read, done, total, added, filled, failed, error } = live;
  const all = Object.entries(state.posts);
  const found = Object.values(state.papers);
  return {
    connected: !!auth,
    username: state.user?.username ?? null,
    callback: callbackUrl(port),
    running: !!live.run,
    phase,
    read,
    done,
    total,
    posts: all.length,
    papers: new Set(found.map((p) => p.paperId).filter((id) => id && ids.has(id))).size,
    waiting: found.filter((p) => !p.paperId).length,
    noLink: all
      .filter(([, p]) => !p.arxiv.length)
      .map(([id, p]) => ({ id, text: p.text, at: p.at }))
      .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")),
    lastSync: state.lastSync,
    added,
    filled,
    failed,
    error,
  };
}
