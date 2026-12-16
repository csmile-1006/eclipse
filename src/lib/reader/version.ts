import "server-only";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface VersionInfo {
  /** Commit this copy runs (null when it isn't a git checkout). */
  local: string | null;
  /** Latest commit on GitHub for this branch (null when it couldn't be checked). */
  remote: string | null;
  updateAvailable: boolean;
  /** How many new commits, and their one-line descriptions (newest first). */
  behindBy: number | null;
  changes: string[];
  /** Started with the `eclipse` command, which can update and restart the app itself. */
  canSelfUpdate: boolean;
  /** Result of the last in-app update, written by bin/eclipse.mjs. */
  lastUpdate: { ok: boolean; error?: string; at: string; from?: string; to?: string } | null;
  checkedAt: string;
}

const ROOT = process.cwd();
// GitHub is asked at most every 15 minutes (a `git ls-remote`; the compare API only when there is news).
const CHECK_EVERY = 15 * 60_000;

function git(args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve) =>
    execFile("git", args, { cwd: ROOT, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, out) =>
      resolve(err ? "" : String(out).trim()),
    ),
  );
}

/** "owner/repo" of the origin remote, for GitHub's compare API. */
function repoOf(url: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url) ?? /\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

async function compare(repo: string, local: string, remote: string) {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/compare/${local}...${remote}`, {
      headers: { "user-agent": "Eclipse/1.0", accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { status?: string; behind_by?: number; ahead_by?: number; commits?: { commit?: { message?: string } }[] };
    return {
      // compare(local...remote): "ahead" means GitHub has commits this copy lacks.
      newer: j.status === "ahead" || j.status === "diverged",
      count: j.ahead_by ?? null,
      changes: (j.commits ?? [])
        .map((c) => (c.commit?.message ?? "").split("\n")[0].trim())
        .filter(Boolean)
        .reverse()
        .slice(0, 12),
    };
  } catch {
    return null;
  }
}

async function lastUpdate(): Promise<VersionInfo["lastUpdate"]> {
  try {
    return JSON.parse(await readFile(path.join(ROOT, ".eclipse-update.json"), "utf8")) as VersionInfo["lastUpdate"];
  } catch {
    return null;
  }
}

let cache: { at: number; info: Omit<VersionInfo, "lastUpdate" | "canSelfUpdate"> } | null = null;

export async function versionInfo(force = false): Promise<VersionInfo> {
  const base = { canSelfUpdate: process.env.ECLIPSE_SUPERVISED === "1", lastUpdate: await lastUpdate() };
  const local = (await git(["rev-parse", "HEAD"])) || null;
  if (cache && !force && cache.info.local === local && Date.now() - cache.at < CHECK_EVERY) return { ...cache.info, ...base };
  let remote: string | null = null;
  let updateAvailable = false;
  let behindBy: number | null = null;
  let changes: string[] = [];
  if (local) {
    const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])) || "main";
    remote = (await git(["ls-remote", "origin", `refs/heads/${branch === "HEAD" ? "main" : branch}`])).split(/\s/)[0] || null;
    if (remote && remote !== local) {
      const repo = repoOf(await git(["remote", "get-url", "origin"]));
      const c = repo ? await compare(repo, local, remote) : null;
      if (c) {
        updateAvailable = c.newer;
        behindBy = c.count;
        changes = c.changes;
      } else {
        // Offline from the API: an update unless GitHub's commit is already part of this copy.
        updateAvailable = (await git(["merge-base", remote, local])) !== remote;
      }
    }
  }
  const info = { local, remote, updateAvailable, behindBy, changes, checkedAt: new Date().toISOString() };
  if (remote) cache = { at: Date.now(), info };
  return { ...info, ...base };
}
