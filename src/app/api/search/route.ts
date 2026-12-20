import type { NextRequest } from "next/server";
import { assertLocal } from "@/lib/reader/local-only";
import { listPapers, readDoc, readPageTexts } from "@/lib/reader/storage";
import type { ZoteroRecord } from "@/lib/reader/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface TextHit {
  id: string;
  page: number; // first page with a match; 0 when it is in the details (abstract, authors, notes, …)
  count: number; // matches in the whole paper
  snippet: string;
}

const norm = (s: string) => s.replace(/-\n(?=[a-z])/g, "").replace(/\s+/g, " ");

/** What can be searched besides the pages: details that came from Zotero. */
const detailTexts = (records: ZoteroRecord[]) =>
  records.map((r) =>
    [
      r.fields.abstractNote,
      r.creators.map((c) => `${c.first} ${c.last}`.trim()).join(", "),
      ...Object.entries(r.fields).flatMap(([k, v]) => (["abstractNote", "title", "url", "accessDate"].includes(k) ? [] : [v])),
      r.tags.map((t) => t.name).join(", "),
      ...r.notes.map((n) => n.text),
    ]
      .filter(Boolean)
      .join(" · "),
  );

/** Full-text search over every paper's extracted text (`?q=`): one hit per paper, with a snippet. */
export async function GET(request: NextRequest) {
  const denied = assertLocal(request);
  if (denied) return denied;
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 200);
  if (q.length < 2) return Response.json({ hits: [] });
  const hits: TextHit[] = [];
  for (const p of await listPapers()) {
    const pages = await readPageTexts(p.id).catch(() => [] as string[]);
    let first: TextHit | null = null;
    let count = 0;
    const scan = (raw: string, page: number) => {
      const text = norm(raw);
      const low = text.toLowerCase();
      for (let at = low.indexOf(q); at >= 0; at = low.indexOf(q, at + q.length)) {
        count++;
        if (!first) {
          const from = Math.max(0, at - 40);
          first = {
            id: p.id,
            page,
            count: 0,
            snippet: `${from > 0 ? "…" : ""}${text.slice(from, at + q.length + 90).trim()}…`,
          };
        }
      }
    };
    pages.forEach((raw, i) => scan(raw, i + 1));
    if (!first) detailTexts(await readDoc<ZoteroRecord[]>(p.id, "zotero", [])).forEach((t) => scan(t, 0));
    if (first) hits.push({ ...(first as TextHit), count });
  }
  return Response.json({ hits });
}
