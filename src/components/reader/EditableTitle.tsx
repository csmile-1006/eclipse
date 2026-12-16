"use client";

import { useState } from "react";
import type { PaperMeta } from "@/lib/reader/types";
import { api } from "./client-api";

/** Paper title in the reader header; click to rename (Enter saves, Esc cancels). */
export function EditableTitle({ paper, onSaved }: { paper: PaperMeta | null; onSaved: (p: PaperMeta) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!paper) return <h1 className="min-w-20 flex-1 lg:min-w-24 truncate text-sm font-medium text-gray-800">불러오는 중…</h1>;
  if (draft !== null)
    return (
      <form
        className="min-w-20 flex-1 lg:min-w-24"
        onSubmit={(e) => {
          e.preventDefault();
          const t = draft.trim();
          setDraft(null);
          if (t && t !== paper.title)
            void api
              .updatePaper(paper.id, { title: t, titleSource: "user" })
              .then(onSaved)
              .catch(() => undefined);
        }}
      >
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => e.currentTarget.form?.requestSubmit()}
          onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
          aria-label="논문 제목"
          className="w-full rounded-md border border-violet-300 px-2 py-1 text-sm outline-none"
        />
      </form>
    );
  return (
    <h1 className="min-w-20 flex-1 lg:min-w-24">
      <button
        type="button"
        onClick={() => setDraft(paper.title)}
        title={`${paper.title}\n(클릭해서 제목 수정)`}
        className="block max-w-full truncate rounded-md px-1.5 py-0.5 text-left text-sm font-medium text-gray-800 hover:bg-gray-100"
        data-title-edit
      >
        {paper.title}
      </button>
    </h1>
  );
}
