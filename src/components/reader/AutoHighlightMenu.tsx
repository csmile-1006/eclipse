"use client";

import { Highlighter, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { AutoHighlightSet } from "./settings";
import { AUTO_SETS, AUTO_STYLE, autoLineStyle, type AutoKind } from "./useAutoHighlights";

const KINDS: AutoKind[] = ["novelty", "method", "result"];

/** Toolbar button + popover: start/stop AI highlights, pick a colour set. */
export function AutoHighlightMenu({
  on,
  disabled,
  busy,
  done,
  total,
  set,
  onToggle,
  onAll,
  onSet,
}: {
  on: boolean;
  disabled: boolean;
  busy: number;
  done: number;
  total: number;
  set: AutoHighlightSet;
  onToggle: () => void;
  onAll: () => void;
  onSet: (s: AutoHighlightSet) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="tight-5 relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-pressed={on}
        title="AI가 논문의 핵심 문장을 자동으로 하이라이트"
        className={cn(
          "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-40",
          on ? "bg-violet-600 text-white" : "text-gray-700 hover:bg-gray-100",
        )}
      >
        <Highlighter className="size-4" />
        <span className="tight-1 max-2xl:hidden">자동 하이라이트</span>
        {busy > 0 && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      </button>
      {open && (
        <div data-auto-menu className="absolute top-full right-0 z-50 mt-2 w-80 overflow-hidden rounded-2xl border border-gray-200 bg-white text-gray-900 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.3)]">
          <div className="flex items-stretch border-b border-gray-100">
            <div className="flex-1 px-4 py-3.5">
              <div className="text-[15px] font-bold">자동 하이라이트</div>
              <p className="mt-0.5 text-xs leading-5 text-gray-500">읽는 페이지마다 핵심 문장을 AI가 골라 색으로 표시해요</p>
              {on && (
                <p className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-500">
                  {busy > 0 && <Loader2 className="size-3.5 animate-spin" />}
                  {done}/{total}쪽 완료
                  {done < total && (
                    <button type="button" onClick={onAll} className="ml-1 font-medium text-violet-700 hover:underline">
                      모든 페이지
                    </button>
                  )}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onToggle}
              className={cn("w-24 shrink-0 text-sm font-bold", on ? "bg-gray-100 text-gray-800 hover:bg-gray-200" : "bg-[#222] text-white hover:bg-black")}
            >
              {on ? "Stop" : "Start"}
            </button>
          </div>
          <div className="px-3 py-3">
            <div className="px-1 pb-1.5 text-[13px] font-semibold">컬러 세트</div>
            {AUTO_SETS.map((s) => (
              <label
                key={s.id}
                className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-gray-50", set === s.id && "bg-gray-50")}
              >
                <input type="radio" name="auto-set" checked={set === s.id} onChange={() => onSet(s.id)} className="accent-violet-600" />
                <span className="flex items-end gap-1">
                  {KINDS.map((k) => {
                    const st = autoLineStyle(k, s.id);
                    return (
                      <span key={k} className="relative block h-3 w-5">
                        <span className="absolute inset-x-0 rounded-[2px]" style={{ top: `${st.top * 100}%`, height: `${st.height * 100}%`, background: st.background }} />
                      </span>
                    );
                  })}
                </span>
                <span className="text-[13px]">{s.label}</span>
              </label>
            ))}
            <div className="mt-2 flex gap-3 border-t border-gray-100 px-1 pt-2.5 text-xs text-gray-600">
              {KINDS.map((k) => (
                <span key={k} className="flex items-center gap-1.5">
                  <span className="h-2.5 w-4 rounded-sm" style={{ background: AUTO_STYLE[k].fill }} />
                  {AUTO_STYLE[k].label}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
