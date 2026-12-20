import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import {
  assertId,
  changeList,
  docVersion,
  getPaper,
  PAPER_DOCS,
  type PaperDoc,
  readDoc,
  saveDoc,
  readChat,
  readExplanations,
  readPageTexts,
  readSummary,
  readTranslations,
  saveChat,
  saveExplanations,
  savePageTexts,
  SHARED_LISTS,
  type SharedList,
  saveSummary,
  saveTranslations,
  updatePaper,
} from "@/lib/reader/storage";
import { TEXT_VERSION, type ChatMessage, type ExplanationEntry } from "@/lib/reader/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Kind = "text" | "summary" | "chat" | "explanations" | "translations" | PaperDoc;
const KINDS = new Set<Kind>(["text", "summary", "chat", "explanations", "translations", ...PAPER_DOCS]);
const isDoc = (k: Kind): k is PaperDoc => (PAPER_DOCS as readonly string[]).includes(k);

async function resolve(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/data">) {
  const denied = assertLocal(request);
  if (denied) return { denied };
  const { id } = await ctx.params;
  const kind = request.nextUrl.searchParams.get("kind") as Kind | null;
  try {
    assertId(id);
  } catch {
    return { denied: Response.json({ error: "invalid id" }, { status: 400 }) };
  }
  if (!kind || !KINDS.has(kind)) return { denied: Response.json({ error: "unknown kind" }, { status: 400 }) };
  if (!(await getPaper(id))) return { denied: Response.json({ error: "not found" }, { status: 404 }) };
  return { id, kind };
}

/** Per-paper saved data: page text, summary, chat history, explanation history, page translations. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/data">) {
  const r = await resolve(request, ctx);
  if ("denied" in r) return r.denied;
  const { id, kind } = r;
  if (isDoc(kind)) {
    // Read before the document: a change in between is then simply asked for again.
    const version = await docVersion(id, kind);
    const headers = { etag: version, "cache-control": "no-store" };
    if (request.headers.get("if-none-match") === version) return new Response(null, { status: 304, headers });
    return Response.json(await readDoc<unknown>(id, kind, null), { headers });
  }
  switch (kind) {
    case "text":
      return Response.json(await readPageTexts(id));
    case "summary":
      return Response.json({ summary: await readSummary(id) });
    case "chat":
      return Response.json(await readChat(id));
    case "explanations":
      return Response.json(await readExplanations(id));
    case "translations":
      return Response.json(await readTranslations(id));
  }
}

export async function PUT(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/data">) {
  const r = await resolve(request, ctx);
  if ("denied" in r) return r.denied;
  const { id, kind } = r;
  try {
    const body: unknown = await request.json();
    if (isDoc(kind)) {
      if (JSON.stringify(body).length > 5_000_000) throw new Error("too large");
      // `If-Match`: only over the version this device last saw; another device may have written since.
      const expected = request.headers.get("if-match");
      if (expected && expected !== (await docVersion(id, kind))) return Response.json({ error: "changed on another device" }, { status: 409 });
      await saveDoc(id, kind, body);
      return new Response(null, { status: 204, headers: { etag: await docVersion(id, kind) } });
    }
    switch (kind) {
      case "text": {
        const pages = body as string[];
        if (!Array.isArray(pages) || pages.some((p) => typeof p !== "string")) throw new Error("expected string[]");
        await savePageTexts(id, pages);
        await updatePaper(id, { hasText: true, textVersion: TEXT_VERSION, pages: pages.length });
        break;
      }
      case "summary": {
        const { summary } = body as { summary?: string };
        if (typeof summary !== "string") throw new Error("expected { summary }");
        await saveSummary(id, summary);
        break;
      }
      case "chat":
        if (!Array.isArray(body)) throw new Error("expected array");
        await saveChat(id, body as ChatMessage[]);
        break;
      case "explanations":
        if (!Array.isArray(body)) throw new Error("expected array");
        await saveExplanations(id, body as ExplanationEntry[]);
        break;
      case "translations":
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("expected object");
        await saveTranslations(id, body as Record<string, string>);
        break;
    }
    return new Response(null, { status: 204 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** { put?: items, remove?: ids } — changes some highlights or pen strokes and leaves what other devices saved. */
export async function PATCH(request: NextRequest, ctx: RouteContext<"/api/papers/[id]/data">) {
  const r = await resolve(request, ctx);
  if ("denied" in r) return r.denied;
  try {
    if (!(SHARED_LISTS as readonly string[]).includes(r.kind)) throw new Error("not a list");
    const { put = [], remove = [] } = (await request.json()) as { put?: { id: string }[]; remove?: string[] };
    if (!Array.isArray(put) || !Array.isArray(remove) || put.some((i) => typeof i?.id !== "string" || !i.id) || remove.some((i) => typeof i !== "string")) throw new Error("expected { put, remove }");
    const { before, after } = await changeList(r.id, r.kind as SharedList, { put, remove });
    return new Response(null, { status: 204, headers: { etag: after, "x-version-before": before } });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
