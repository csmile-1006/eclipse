import "server-only";
import { importFromUrl } from "./importPaper";
import { arxivOfLink, plainText } from "./paperPage";
import { updatePaper } from "./storage";
import type { XPostPapers } from "./types";

/** Finding the arXiv papers in X posts. */

/** Papers that came from X get this tag. */
export const X_TAG = "X";

interface XLink {
  expanded_url?: string | null;
  unwound_url?: string | null;
}
interface XNote {
  text?: string;
  entities?: { urls?: XLink[] | null };
}
export interface XPost {
  id: string;
  text?: string;
  created_at?: string;
  entities?: { urls?: XLink[] | null };
  /** The full text of a long post (`note_tweet` in older versions of the API). */
  note_post?: XNote;
  note_tweet?: XNote;
}

/** The post behind a link such as https://x.com/name/status/123?s=46. */
export const postIdOf = (url: string): string | null => /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/]+\/(?:web\/)?status(?:es)?\/(\d+)/i.exec(url.trim())?.[1] ?? null;

const noteOf = (p: XPost) => p.note_post ?? p.note_tweet;
const linksOf = (p: XPost): string[] =>
  [...(p.entities?.urls ?? []), ...(noteOf(p)?.entities?.urls ?? [])].flatMap((u) => [u.unwound_url, u.expanded_url]).filter((u): u is string => !!u);

/** arXiv papers a post links to (arXiv itself, alphaXiv, ar5iv, Hugging Face papers, arXiv DOIs) or names ("arXiv:2401.01234"). */
export function arxivIn(p: XPost): string[] {
  const ids = linksOf(p).map(arxivOfLink);
  for (const m of `${p.text ?? ""}\n${noteOf(p)?.text ?? ""}`.matchAll(/arxiv\s*[:.]?\s*(\d{4}\.\d{4,5})(?!\d)/gi)) ids.push(m[1]);
  return [...new Set(ids.filter((id): id is string => !!id && /^\d{2}(0[1-9]|1[0-2])\./.test(id)))];
}

/** Other posts this one quotes or links to. */
export const quotedBy = (p: XPost): string[] =>
  linksOf(p)
    .map(postIdOf)
    .filter((id): id is string => !!id && id !== p.id);

export const snippet = (p: XPost) =>
  (noteOf(p)?.text ?? p.text ?? "")
    .replace(/https:\/\/t\.co\/\w+/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

// ---------- a single post, without signing in ----------

const get = (url: string) =>
  fetch(url, { redirect: "manual", headers: { "user-agent": "Eclipse/1.0" }, signal: AbortSignal.timeout(15_000) }).catch(() => {
    throw new Error("X에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
  });

/** A public post as X hands it to pages that embed it. Links come shortened (t.co), so each is followed one step. */
async function readPost(id: string): Promise<XPost & { author: string | null }> {
  const res = await get(`https://publish.x.com/oembed?${new URLSearchParams({ url: `https://x.com/i/status/${id}`, omit_script: "1", dnt: "1" })}`);
  if (res.status === 403 || res.status === 404) throw new Error("이 X 글을 읽지 못했어요. 비공개 계정의 글이거나 지워진 글일 수 있어요.");
  if (!res.ok) throw new Error(`X가 글을 보내 주지 않았어요 (${res.status}). 조금 뒤 다시 시도해 주세요.`);
  const { html = "", author_name = null } = (await res.json()) as { html?: string; author_name?: string | null };
  const body = /<p[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
  const short = [...new Set([...body.matchAll(/href="(https:\/\/t\.co\/\w+)/g)].map((m) => m[1]))];
  const urls = await Promise.all(short.map(async (u) => ({ expanded_url: (await get(u)).headers.get("location") })));
  return { id, text: plainText(body), author: author_name, entities: { urls } };
}

/** Links to X itself (photos, quoted posts) and to videos lead to no paper. */
const isPage = (url: string) => URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) && !/(^|\.)(x|twitter|t|youtube)\.(com|co)$|(^|\.)youtu\.be$/.test(new URL(url).hostname);

/** Adds the papers a post links to, or that are in a post it quotes: on arXiv, else as a PDF or on a project page. */
export async function addFromPost(url: string): Promise<XPostPapers> {
  const id = postIdOf(url);
  if (!id) throw new Error("X 글 링크가 아니에요 (예: https://x.com/이름/status/123…).");
  const post = await readPost(id);
  let arxiv = arxivIn(post);
  const quoted = arxiv.length ? [] : await Promise.all(quotedBy(post).map((q) => readPost(q).catch(() => null)));
  arxiv = [...new Set([...arxiv, ...quoted.flatMap((q) => (q ? arxivIn(q) : []))])];
  const papers: XPostPapers["papers"] = [];
  const failed: string[] = [];
  const links = [...new Set([post, ...quoted].flatMap((p) => (p ? linksOf(p) : [])).filter(isPage))];
  for (const link of arxiv.length ? arxiv.map((a) => `https://arxiv.org/abs/${a}`) : links.slice(0, 5)) {
    try {
      const { paper, outcome } = await importFromUrl(link, { found: true });
      if (outcome === "added") await updatePaper(paper.id, { tags: [...(paper.tags ?? []), X_TAG] });
      if (!papers.some((p) => p.id === paper.id)) papers.push({ id: paper.id, title: paper.title, authors: paper.authors ?? "", folder: paper.folder ?? null, link, outcome });
    } catch (e) {
      failed.push(`${link} ${(e as Error).message}`);
    }
  }
  return { author: post.author, text: post.text ?? "", quoted: quoted.flatMap((q) => (q?.text ? [q.text] : [])), links, papers, failed };
}
