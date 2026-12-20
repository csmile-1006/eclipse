// Shared types for the local paper reader.

export type Provider = "claude" | "codex";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export type AiTask =
  | "explain"
  | "translate"
  | "translate-page"
  | "summary"
  | "chat"
  | "figure"
  | "keywords"
  | "tldr"
  | "ref-summary"
  | "auto-highlight";

/** Version of the page-text extraction; 2 leaves out figure text. */
export const TEXT_VERSION = 2;

export interface PaperMeta {
  id: string;
  title: string;
  fileName: string;
  source: string | null; // original URL, if imported from the web
  pages: number;
  addedAt: string;
  lastOpenedAt: string | null;
  lastPage: number;
  hasText: boolean;
  /** How the stored page text was extracted (`TEXT_VERSION`); older text is extracted again. */
  textVersion?: number;
  /** Library organisation (all optional for papers saved by older versions). */
  folder?: string | null; // "Parent/Child" path
  tags?: string[];
  favorite?: boolean;
  authors?: string;
  year?: number | null;
  /** Where the title came from; one the reader typed or Zotero has is never replaced by a guess. */
  titleSource?: "file" | "pdf" | "page" | "lookup" | "user" | "zotero";
  /** Short personal note: why this paper matters. */
  memo?: string;
  /** Times cited (Semantic Scholar), refreshed weekly; null when the paper wasn't found. */
  citations?: number | null;
  citationsAt?: string;
  /** The paper's own DOI (found in the PDF, its source link or Semantic Scholar, or typed in). */
  doi?: string;
  /** BibTeX citation key (\\cite{…}); generated once, then kept stable unless the reader edits it. */
  citeKey?: string;
  /** Fingerprint of the PDF file, to spot the same paper added twice. */
  sha256?: string;
  /** Only the details are known (e.g. from Zotero); there is no PDF to open yet. */
  noPdf?: boolean;
  /** Set on an add request's answer when the paper was already in the library. */
  duplicate?: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface ExplanationEntry {
  id: string;
  kind: "explain" | "translate" | "figure";
  page: number;
  quote: string; // selected text, or "" for a figure
  answer: string;
  provider: Provider;
  createdAt: string;
}

export interface AiRequest {
  provider: Provider;
  model?: string;
  effort?: Effort;
  task: AiTask;
  paperId: string;
  page?: number; // 1-based
  /** translate-page: this request translates part `part` (0-based) of `parts` of the page. */
  part?: number;
  parts?: number;
  text?: string; // selection
  question?: string; // chat
  history?: { role: "user" | "assistant"; content: string }[];
  image?: string; // data:image/png;base64,...
  lang?: string; // target language, e.g. "한국어"
  /** Personal instructions from settings (each ≤ 4000 chars). */
  custom?: { system?: string; explain?: string; keywords?: string; tldr?: string; summary?: string };
  /** Other library papers to use as extra context in chat ("참고 논문 추가"). */
  refPaperIds?: string[];
  /** Filled in by the server from refPaperIds. */
  refPapers?: { title: string; text: string }[];
}

export interface ModelOption {
  id: string;
  label: string;
  description: string;
  efforts: Effort[];
  defaultEffort: Effort | null;
}

export interface ProviderStatus {
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  detail: string | null; // e.g. "ChatGPT 계정", "Claude 구독"
}

export interface LoginSession {
  provider: Provider;
  running: boolean;
  urls: string[];
  deviceCode: string | null;
  waitingForCode: boolean;
  output: string;
  exitCode: number | null;
  startedAt: string;
}

export interface ConnectState {
  claude: ProviderStatus;
  codex: ProviderStatus;
  models: Record<Provider, ModelOption[]>;
  sessions: Partial<Record<Provider, LoginSession>>;
}

export type HighlightColor = "yellow" | "green" | "blue" | "pink" | "purple";

export interface Highlight {
  id: string;
  page: number;
  color: HighlightColor;
  /** Drawn as a line under the text instead of over it. */
  style?: "underline";
  /** Colour of an underline drawn with the pen, when it is none of the highlight colours. */
  ink?: string;
  text: string;
  /** Boxes as fractions (0–1) of the page width/height, so they survive zooming. */
  rects: { x: number; y: number; w: number; h: number }[];
  note: string;
  createdAt: string;
}

export interface Reference {
  label: string; // "12" for numeric styles, "Smith 2020" for author–year
  text: string; // raw reference text
  title: string | null;
  year: string | null;
  firstAuthor: string | null;
  arxivId: string | null;
  doi: string | null;
  url: string | null;
}

export interface ReferenceList {
  style: "numeric" | "author-year" | "none";
  items: Reference[];
  /** Parser version; cached lists from an older parser are re-parsed. */
  v?: number;
}

/** Metadata about a cited paper from Semantic Scholar / arXiv. */
export interface PaperLookup {
  found: boolean;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  abstract: string | null;
  tldr: string | null;
  citationCount: number | null;
  url: string | null; // landing page
  pdfUrl: string | null; // open-access PDF, if any
  arxivId: string | null;
  source: "semanticscholar" | "arxiv" | null;
}

/** Everything Zotero knew about an item, kept as it was (`zotero.json` of a paper is a list of these). */
export interface ZoteroRecord {
  key: string;
  type: string; // "journalArticle", "preprint", …
  addedAt: string;
  /** Every field by its Zotero name: title, abstractNote, publicationTitle, volume, extra, … */
  fields: Record<string, string>;
  creators: { type: string; first: string; last: string }[];
  /** `auto`: added by the site the item came from, not by you. */
  tags: { name: string; auto: boolean }[];
  collections: string[];
  notes: { key: string; text: string; html: string }[];
  annotations: { key: string; page: number; color: string; text: string; comment: string }[];
}

/** The link to the Zotero library on this computer. */
export interface ZoteroStatus {
  /** A Zotero data folder was found (or the one you gave is valid). */
  found: boolean;
  dir: string;
  enabled: boolean;
  running: boolean;
  done: number;
  total: number;
  /** Papers in Eclipse that are linked to a Zotero item. */
  linked: number;
  /** Zotero items that have a PDF, but not on this computer yet. */
  missing: number;
  lastSync: string | null;
  /** What the last finished sync did. */
  added: number;
  /** How many of `added` came without a PDF. */
  addedRecords: number;
  /** Highlights and drawings brought over. */
  annotations: number;
  updated: number;
  failed: string[];
  error: string | null;
}

/** The X bookmarks link, and what its last check did. */
export interface XStatus {
  connected: boolean;
  username: string | null;
  /** Address to register as the callback URL of your X app. */
  callback: string;
  running: boolean;
  /** Reading bookmarks, then fetching the papers found in them (`done` of `total`). */
  phase: "bookmarks" | "papers";
  read: number;
  done: number;
  total: number;
  /** Bookmarked posts read so far, and the papers in Eclipse they led to. */
  posts: number;
  papers: number;
  /** Papers found but not fetched yet. */
  waiting: number;
  /** Bookmarked posts without an arXiv link, newest first. */
  noLink: { id: string; text: string; at: string | null }[];
  lastSync: string | null;
  added: number;
  /** Papers that were here without a PDF and got one. */
  filled: number;
  failed: string[];
  error: string | null;
}

/** The papers added from one X post. */
export interface XPostPapers {
  author: string | null;
  /** What the post and the posts it quotes say, to find the paper by when there is no link. */
  text: string;
  quoted: string[];
  /** Web pages they link to. */
  links: string[];
  papers: { id: string; title: string; authors: string; folder: string | null; link: string; outcome: "added" | "filled" | "duplicate" }[];
  failed: string[];
}

export interface Keyword {
  term: string;
  definition: string;
}
