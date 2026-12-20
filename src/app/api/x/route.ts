import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { beginLogin, disconnectX, startSync, xStatus } from "@/lib/reader/xBookmarks";
import { addFromPost } from "@/lib/reader/xPost";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const portOf = (request: NextRequest) => /:(\d+)$/.exec(request.headers.get("host") ?? "")?.[1] ?? process.env.PORT ?? "3000";

export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  return Response.json(await xStatus(portOf(request)));
}

/**
 * { action: "connect", clientId } → { url } of the X page to approve access on.
 * { action: "add", url } → the papers added from that X post; works without the link above.
 * { action: "disconnect" } | { action: "sync", force? } → the status; syncing goes on in the background.
 */
export async function POST(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  try {
    const body = (await request.json()) as { action?: string; clientId?: unknown; url?: unknown; force?: unknown };
    if (body.action === "connect") return Response.json({ url: beginLogin(String(body.clientId ?? ""), portOf(request)) });
    if (body.action === "add") return Response.json(await addFromPost(String(body.url ?? "")));
    if (body.action === "disconnect") await disconnectX();
    else if (body.action === "sync") startSync(body.force === true);
    else throw new Error("unknown action");
    return Response.json(await xStatus(portOf(request)));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
