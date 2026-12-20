"use client";

import { Folder, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PaperMeta } from "@/lib/reader/types";

/** Star (save to library) and the paper's folder; both open the "라이브러리에 추가" dialog. */
export function PaperOrganize({ paper, onOpen }: { paper: PaperMeta; onOpen: () => void }) {
  const leaf = paper.folder ? paper.folder.slice(paper.folder.lastIndexOf("/") + 1) : null;
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        title={paper.favorite ? "라이브러리에 저장됨" : "라이브러리에 저장"}
        aria-label={paper.favorite ? "라이브러리에 저장됨" : "라이브러리에 저장"}
        aria-pressed={!!paper.favorite}
        onClick={onOpen}
        className={cn("tight-4 rounded-lg p-1.5 hover:bg-gray-100", paper.favorite ? "text-amber-400" : "text-gray-400")}
      >
        <Star className={cn("size-4", paper.favorite && "fill-current")} />
      </button>
      {leaf && (
        <button
          type="button"
          title={`폴더: ${paper.folder!.split("/").join(" / ")}`}
          onClick={onOpen}
          className="tight-2 flex max-w-40 items-center gap-1 rounded-lg px-1.5 py-1.5 text-xs text-gray-600 hover:bg-gray-100"
        >
          <Folder className="size-3.5 shrink-0" />
          <span className="tight-1 truncate max-xl:hidden">{leaf}</span>
        </button>
      )}
    </div>
  );
}
