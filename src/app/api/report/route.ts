import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { REPORT_LABEL, REPORT_REPO, diagnostics, fileIssue, ghReady } from "@/lib/reader/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where a bug report goes, whether it can be filed directly (gh signed in), and this install's diagnostics. */
export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  // Checked afresh each time the dialog opens: the user may have just signed in to (or out of) gh.
  const [gh, diag] = await Promise.all([ghReady(true), diagnostics()]);
  return Response.json({ repo: REPORT_REPO, label: REPORT_LABEL, gh, diagnostics: diag });
}

/** Files the report as a GitHub issue with the GitHub CLI. Body: { title, body }. */
export async function POST(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  try {
    const { title, body } = (await request.json()) as { title?: unknown; body?: unknown };
    if (typeof title !== "string" || !title.trim() || title.length > 200) throw new Error("제목을 200자 안으로 적어 주세요.");
    if (typeof body !== "string" || body.length > 60_000) throw new Error("내용이 너무 길어요.");
    if (!(await ghReady())) return Response.json({ error: "GitHub CLI(gh)가 로그인되어 있지 않아요." }, { status: 409 });
    return Response.json({ url: await fileIssue(title.trim(), body) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
