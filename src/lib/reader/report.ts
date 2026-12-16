import "server-only";
import { execFile, spawn } from "node:child_process";
import os from "node:os";
import { providerStatus } from "./connect";
import { versionInfo } from "./version";

/** Where bug reports go: the Eclipse repository's GitHub issues (ECLIPSE_REPORT_REPO overrides). */
export const REPORT_REPO = process.env.ECLIPSE_REPORT_REPO || "wngjs3/eclipse";
/** Label on every report sent from the app, so they're easy to list: gh issue list --label app-report */
export const REPORT_LABEL = "app-report";

/** Facts about this install that help reproduce a bug — no paths, user names or paper content. */
export interface ReportDiagnostics {
  version: string | null;
  os: string;
  node: string;
  ai: string;
  supervised: boolean;
}

const run = (file: string, args: string[], timeout = 8000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(file, args, { timeout, encoding: "utf8" }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stdout ?? ""}${stderr ?? ""}`.trim() }),
    );
  });

let ghCache: { at: number; ok: boolean } | null = null;

/** Is the GitHub CLI installed and signed in? Then reports are filed directly, without a browser step. */
export async function ghReady(fresh = false): Promise<boolean> {
  if (!fresh && ghCache && Date.now() - ghCache.at < 5 * 60_000) return ghCache.ok;
  const ok = (await run("gh", ["auth", "status", "--hostname", "github.com"])).ok;
  ghCache = { at: Date.now(), ok };
  return ok;
}

export async function diagnostics(): Promise<ReportDiagnostics> {
  const [v, claude, codex] = await Promise.all([
    versionInfo().catch(() => null),
    providerStatus("claude").catch(() => null),
    providerStatus("codex").catch(() => null),
  ]);
  const ai = (
    [
      ["Claude Code", claude],
      ["Codex", codex],
    ] as const
  )
    .map(([name, s]) => (s?.installed ? `${name} ${(s.version ?? "").replace(/\s*\(.*\)$/, "")}${s.loggedIn ? "" : " (로그인 안 됨)"}`.trim() : `${name} 없음`))
    .join(" · ");
  return {
    version: v?.local?.slice(0, 7) ?? null,
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    node: process.version,
    ai,
    supervised: process.env.ECLIPSE_SUPERVISED === "1",
  };
}

/** Files the issue with `gh` (the user's own GitHub sign-in). Returns the issue URL. */
export async function fileIssue(title: string, body: string): Promise<string> {
  const create = (withLabel: boolean) =>
    new Promise<{ ok: boolean; out: string }>((resolve) => {
      const args = ["issue", "create", "--repo", REPORT_REPO, "--title", title, "--body-file", "-", ...(withLabel ? ["--label", REPORT_LABEL] : [])];
      const child = spawn("gh", args, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (out += d.toString()));
      const timer = setTimeout(() => child.kill(), 30_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ ok: false, out: e.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ ok: code === 0, out: out.trim() });
      });
      child.stdin.end(body);
    });
  // Someone without rights to label issues in the repo can still file one, without the label.
  let r = await create(true);
  if (!r.ok && /label/i.test(r.out)) r = await create(false);
  const url = /https:\/\/github\.com\/\S+\/issues\/\d+/.exec(r.out)?.[0];
  if (!r.ok || !url) throw new Error(r.out.split("\n").slice(-2).join(" ").slice(0, 300) || "gh issue create failed");
  return url;
}
