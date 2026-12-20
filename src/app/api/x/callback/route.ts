import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { finishLogin } from "@/lib/reader/xBookmarks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** X sends you back here after you approve (or refuse) access. */
export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  try {
    await finishLogin({ code: q.get("code"), state: q.get("state"), error: q.get("error") });
    return new Response(null, { status: 303, headers: { location: "/" } });
  } catch (e) {
    return new Response(
      `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Eclipse</title><body style="font:16px/1.7 system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem"><h1 style="font-size:1.25rem">X 연결을 마치지 못했어요</h1><p>${escape((e as Error).message)}</p><p><a href="/">Eclipse로 돌아가기</a></p></body></html>`,
      { status: 400, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
}
