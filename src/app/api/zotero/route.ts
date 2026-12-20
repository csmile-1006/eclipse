import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { connectZotero, disconnectZotero, startSync, zoteroStatus } from "@/lib/reader/zotero";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  return Response.json(await zoteroStatus());
}

/**
 * { action: "connect", dir? } | { action: "disconnect" } | { action: "sync", force? } → the status.
 * Syncing goes on in the background; ask with GET until `running` is false.
 */
export async function POST(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  try {
    const body = (await request.json()) as { action?: string; dir?: unknown; force?: unknown };
    if (body.action === "connect") await connectZotero(typeof body.dir === "string" ? body.dir.slice(0, 1000) : undefined);
    else if (body.action === "disconnect") await disconnectZotero();
    else if (body.action === "sync") startSync(body.force === true);
    else throw new Error("unknown action");
    return Response.json(await zoteroStatus());
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
