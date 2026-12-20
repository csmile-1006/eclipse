"use client";

import { memo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import { cn } from "@/lib/utils";
import type { Source } from "./sources";
import { useLatest } from "./useLatest";

const PROTECT = /(`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$)/;

/** "(p. 4)", "p.4", "pp. 3–5" → page links, and "[3]" → source links (outside code and math). */
function linkify(
  md: string,
  pages: boolean,
  sources?: Map<number, Source>,
): string {
  return md
    .split(PROTECT)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      let out = part;
      if (sources?.size)
        out = out.replace(/\[(\d{1,3})\](?!\()/g, (m, n: string) =>
          sources.has(Number(n)) ? `[\\[${n}\\]](#eclipse-src-${n})` : m,
        );
      if (pages)
        out = out.replace(
          /\b(pp?\.)\s?(\d{1,4})(?:\s?[–-]\s?(\d{1,4}))?\b/g,
          (m, _p, a: string) => `[${m}](#eclipse-page-${a})`,
        );
      return out;
    })
    .join("");
}

interface Props {
  children: string;
  className?: string;
  onPage?: (page: number) => void;
  /** Answer sources: "[n]" markers become buttons. */
  sources?: Map<number, Source>;
  onSource?: (s: Source, anchor: HTMLElement) => void;
}

/**
 * Parsing a long answer takes longer than a frame, and the panels it is shown in are redrawn while you scroll and
 * write: it is only parsed again when the text itself changes.
 */
export function Markdown({ children, className, onPage, sources, onSource }: Props) {
  const act = useLatest({ page: (n: number) => onPage?.(n), source: (s: Source, anchor: HTMLElement) => onSource?.(s, anchor) });
  return (
    <Parsed className={className} onPage={onPage && act.page} sources={sources} onSource={onSource && act.source}>
      {children}
    </Parsed>
  );
}

const Parsed = memo(function Parsed({ children, className, onPage, sources, onSource }: Props) {
  const active = !!onPage || !!(sources?.size && onSource);
  return (
    <div className={cn("reader-md", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={
          active
            ? {
                a: ({ href, children: c }) => {
                  const pg = /^#eclipse-page-(\d+)$/.exec(href ?? "");
                  const src = /^#eclipse-src-(\d+)$/.exec(href ?? "");
                  if (src && sources?.has(Number(src[1])) && onSource)
                    return (
                      <button
                        type="button"
                        data-source={src[1]}
                        onClick={(e) =>
                          onSource(
                            sources.get(Number(src[1]))!,
                            e.currentTarget,
                          )
                        }
                        className="mx-px align-baseline text-[0.85em] font-medium text-blue-600 hover:underline"
                      >
                        [{src[1]}]
                      </button>
                    );
                  if (pg && onPage)
                    return (
                      <button
                        type="button"
                        data-page-link={pg[1]}
                        onClick={() => onPage(Number(pg[1]))}
                        className="font-medium text-violet-700 hover:underline"
                      >
                        {c}
                      </button>
                    );
                  return (
                    <a href={href} target="_blank" rel="noreferrer">
                      {c}
                    </a>
                  );
                },
              }
            : undefined
        }
      >
        {active ? linkify(children, !!onPage, sources) : children}
      </ReactMarkdown>
    </div>
  );
});

const inlineComponents = {
  p: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
};

/** A sentence of Markdown (with math) rendered inline, without a wrapping paragraph. */
export const InlineMarkdown = memo(function InlineMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={inlineComponents}
      // A translated sentence like "1. ..." must not turn into a list inside a paragraph.
      disallowedElements={[
        "ol",
        "ul",
        "li",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "blockquote",
        "pre",
        "table",
        "hr",
      ]}
      unwrapDisallowed
    >
      {children}
    </ReactMarkdown>
  );
});
