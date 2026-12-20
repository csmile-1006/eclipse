"use client";

import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Lightbulb,
  Link2,
  Loader2,
  MessageCircle,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import type { Keyword, PaperMeta } from "@/lib/reader/types";
import { api } from "./client-api";
import { useConnectState } from "./ConnectPanel";
import { Markdown } from "./Markdown";
import { formatMathForCopy, useSettings } from "./settings";
import { resolveSource, splitSources, stripSources, type Source } from "./sources";
import type { ChatState } from "./usePanelState";

export interface SourceHandlers {
  paperId: string;
  onLocate: (page: number, quote: string) => void;
  onJump: (page: number) => void;
}

/** Closes a dropdown on a click outside `ref` or on Escape. */
function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close]);
}

// ---------- copy button ----------

function CopyButton({ text, label = "복사" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
      className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
    >
      {done ? <Check className="size-4" /> : <Copy className="size-4" />}
    </button>
  );
}

// ---------- answer with [n] sources ----------

export function AnswerMarkdown({ text, busy, className, src }: { text: string; busy?: boolean; className?: string; src: SourceHandlers }) {
  const { body, sources } = useMemo(() => splitSources(text), [text]);
  const [open, setOpen] = useState<{ s: Source; anchor: DOMRect } | null>(null);
  return (
    <>
      <Markdown
        className={cn(className, busy && "reader-caret")}
        onPage={src.onJump}
        sources={sources}
        onSource={(s, el) => setOpen({ s, anchor: el.getBoundingClientRect() })}
      >
        {body}
      </Markdown>
      {open && <SourcePopover source={open.s} anchor={open.anchor} src={src} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Shows the cited sentence first; moving the reader only happens on request. */
function SourcePopover({ source, anchor, src, onClose }: { source: Source; anchor: DOMRect; src: SourceHandlers; onClose: () => void }) {
  const [info, setInfo] = useState<{ page: number; sentence: string; index: number | null } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let alive = true;
    void resolveSource(src.paperId, source).then((r) => alive && setInfo(r));
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    setTimeout(() => document.addEventListener("mousedown", onDown), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [source, src.paperId, onClose]);

  const W = 360;
  const left = Math.max(12, Math.min(window.innerWidth - W - 12, anchor.left - W / 2));
  const below = anchor.bottom + 8 + 260 < window.innerHeight;
  const style: React.CSSProperties = below ? { left, top: anchor.bottom + 8, width: W } : { left, bottom: window.innerHeight - anchor.top + 8, width: W };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="출처"
      data-source-popover
      className="fixed z-[70] rounded-2xl border border-gray-200 bg-white p-4 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.35)]"
      style={style}
    >
      <div className="text-xs font-medium text-gray-400">출처</div>
      <div className="mt-2 text-xs text-gray-400">
        {info ? `${info.page}페이지${info.index ? ` · 문장 ${info.index}` : ""}` : `${source.p}페이지`}
      </div>
      <p className="mt-1.5 max-h-48 overflow-y-auto text-[14px] leading-6 text-gray-900">
        {info ? info.sentence : <Loader2 className="size-4 animate-spin text-gray-400" />}
      </p>
      <p className="mt-3 text-[11px] leading-4 text-gray-400">PDF에 따라 위치가 조금 어긋나 근처 문단으로 이동할 수도 있어요.</p>
      <div className="mt-3 flex justify-end gap-1.5 text-[13px]">
        <button
          type="button"
          onClick={() => {
            src.onLocate(info?.page ?? source.p, info?.sentence ?? source.q);
            onClose();
          }}
          className="rounded-lg px-3 py-1.5 font-medium text-gray-800 hover:bg-gray-100"
        >
          출처 근처로 이동
        </button>
        <button
          type="button"
          onClick={() => {
            src.onJump(info?.page ?? source.p);
            onClose();
          }}
          className="rounded-lg bg-gray-100 px-3 py-1.5 font-medium text-blue-600 hover:bg-gray-200"
        >
          페이지로 이동
        </button>
      </div>
    </div>,
    document.body,
  );
}

// ---------- discussion thread ----------

function Thinking({ startedAt }: { startedAt: number | null }) {
  const { settings } = useSettings();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
  return (
    <div className="flex items-center gap-2 text-[13px] text-gray-500">
      <Loader2 className="size-4 animate-spin" />
      생각 중… {sec > 0 && `${sec}초`}
      {settings.provider === "codex" && sec > 4 && <span className="text-gray-400">· Codex는 답을 다 만든 뒤 한 번에 보여줘요</span>}
    </div>
  );
}

/** "토론" section: thread picker + messages. The composer lives at the bottom of the panel. */
export function DiscussionSection({ chat, page, src }: { chat: ChatState; page: number; src: SourceHandlers }) {
  const { settings } = useSettings();
  const [collapsed, setCollapsed] = useState(false);
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const { threads, active, messages, busy, startedAt } = chat;
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const closePicker = useCallback(() => setPicker(false), []);
  useDismiss(pickerRef, picker, closePicker);

  const threadMarkdown = messages
    .map((m) => (m.role === "user" ? `**Q.** ${m.content}` : formatMathForCopy(stripSources(m.content), settings.mathCopy)))
    .join("\n\n");

  return (
    <section data-discussion className="px-2 pt-2 pb-4">
      <div className="flex items-center gap-1 py-2">
        <button type="button" onClick={() => setCollapsed((v) => !v)} className="flex items-center gap-1.5 text-[15px] font-bold text-gray-900">
          <ChevronDown className={cn("size-4 text-gray-400 transition-transform", collapsed && "-rotate-90")} />
          토론
        </button>
        <div className="ml-auto flex items-center">
          {messages.length > 0 && <CopyButton text={threadMarkdown} label="토론 복사" />}
          <button type="button" title="새 토론" aria-label="새 토론" onClick={chat.createThread} className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <Plus className="size-4" />
          </button>
        </div>
      </div>
      {!collapsed && (
        <>
          <div className="relative" ref={pickerRef}>
            <button
              type="button"
              onClick={() => setPicker((v) => !v)}
              className="flex w-full items-center gap-2.5 rounded-xl border border-gray-200 px-3.5 py-2.5 text-left text-[14px] font-semibold text-gray-900 hover:bg-gray-50"
              aria-expanded={picker}
            >
              <MessageCircle className="size-4 shrink-0 text-gray-500" />
              <span className="min-w-0 flex-1 truncate">{active?.title ?? "새 토론"}</span>
              <ChevronDown className="size-4 text-gray-400" />
            </button>
            {picker && (
              <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-xl border border-gray-200 bg-white p-1 shadow-lg">
                {[...threads].reverse().map((t) => (
                  <div key={t.id} className={cn("group flex items-center rounded-lg", t.id === active?.id && "bg-violet-50")}>
                    <button
                      type="button"
                      onClick={() => {
                        chat.setActiveId(t.id);
                        setPicker(false);
                      }}
                      className="min-w-0 flex-1 truncate px-3 py-2 text-left text-[13px] text-gray-800"
                    >
                      {t.title}
                      <span className="ml-2 text-[11px] text-gray-400">{t.messages.filter((m) => m.role === "user").length}개 질문</span>
                    </button>
                    <button
                      type="button"
                      aria-label="토론 삭제"
                      onClick={() => {
                        if (t.messages.length === 0 || confirm(`"${t.title}" 토론을 삭제할까요?`)) chat.deleteThread(t.id);
                      }}
                      className="mr-1 hidden rounded p-1 text-gray-400 group-hover:block pointer-coarse:block hover:bg-gray-100 hover:text-red-600"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    chat.createThread();
                    setPicker(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[13px] text-violet-700 hover:bg-violet-50"
                >
                  <Plus className="size-3.5" /> 새 토론
                </button>
              </div>
            )}
          </div>

          <div className="mt-5 space-y-5">
            {messages.length === 0 && (
              <p className="px-1 text-[13px] leading-6 text-gray-500">
                논문에 대해 무엇이든 물어보세요. 답변의 <span className="font-medium text-blue-600">[1]</span> 같은 출처를 누르면 근거 문장을 보여드려요.
              </p>
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex flex-col items-end">
                  {editing?.index === i ? (
                    <div className="w-full rounded-2xl border border-gray-300 p-2">
                      <textarea
                        autoFocus
                        value={editing.text}
                        onChange={(e) => setEditing({ index: i, text: e.target.value })}
                        rows={Math.min(6, Math.max(2, editing.text.split("\n").length))}
                        className="w-full resize-none bg-transparent px-1 text-[14px] outline-none"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button type="button" onClick={() => setEditing(null)} className="rounded-lg px-3 py-1 text-[13px] text-gray-600 hover:bg-gray-100">
                          취소
                        </button>
                        <button
                          type="button"
                          disabled={busy || !editing.text.trim()}
                          onClick={() => {
                            void chat.send(editing.text, page, i);
                            setEditing(null);
                          }}
                          className="rounded-lg bg-gray-900 px-3 py-1 text-[13px] font-medium text-white disabled:opacity-40"
                        >
                          보내기
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="max-w-[85%] rounded-2xl bg-[#111] px-4 py-2.5 text-[15px] leading-6 whitespace-pre-wrap text-white">{m.content}</div>
                  )}
                  {editing?.index !== i && (
                    <div className="mt-1 flex">
                      <CopyButton text={m.content} />
                      <button
                        type="button"
                        title="질문 수정"
                        aria-label="질문 수정"
                        disabled={busy}
                        onClick={() => setEditing({ index: i, text: m.content })}
                        className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-30"
                      >
                        <Pencil className="size-4" />
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div key={i} className="px-1">
                  {m.content ? (
                    <AnswerMarkdown text={m.content} busy={busy && i === messages.length - 1} className="text-[15px] leading-7" src={src} />
                  ) : (
                    <Thinking startedAt={startedAt} />
                  )}
                  {m.content && !(busy && i === messages.length - 1) && (
                    <div className="mt-1 -ml-1.5">
                      <CopyButton text={formatMathForCopy(stripSources(m.content), settings.mathCopy)} />
                    </div>
                  )}
                </div>
              ),
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ---------- composer ----------

const SUGGESTIONS = [
  "이 논문이 해결하려는 문제는 뭐야?",
  "핵심 아이디어를 쉽게 설명해줘",
  "실험 설정과 데이터셋은?",
  "주요 결과를 수치와 함께 정리해줘",
  "이 논문의 한계와 약점은?",
  "후속 연구로 무엇을 해볼 수 있을까?",
];

export function Composer({
  chat,
  page,
  keywords,
  paperId,
  seed,
  onSeedUsed,
}: {
  chat: ChatState;
  page: number;
  keywords: Keyword[] | null;
  paperId: string;
  seed: string | null;
  onSeedUsed: () => void;
}) {
  const { input, setInput, busy, send, stop, refPapers, setRefPapers } = chat;
  const [tips, setTips] = useState(false);
  const [refMenu, setRefMenu] = useState<PaperMeta[] | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const closeMenus = useCallback(() => {
    setTips(false);
    setRefMenu(null);
  }, []);
  useDismiss(boxRef, tips || !!refMenu, closeMenus);

  useEffect(() => {
    if (!seed) return;
    setInput(`"${seed}"\n\n`);
    onSeedUsed();
    requestAnimationFrame(() => {
      const el = area.current;
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = el.value.length;
      }
    });
  }, [seed, onSeedUsed, setInput]);

  const suggestions = [...SUGGESTIONS.slice(0, 4), ...(keywords ?? []).slice(0, 3).map((k) => `"${k.term.replace(/\s*\(.*\)$/, "")}"란 무엇이고 이 논문에서 왜 중요해?`)];

  return (
    <div className="shrink-0 px-3 pt-2 pb-3">
      <div ref={boxRef} className="relative rounded-2xl border border-gray-300 bg-white px-4 pt-3 pb-2.5 focus-within:border-gray-400" data-composer>
        <div className="flex items-start gap-2">
          <textarea
            ref={area}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input, page);
              }
            }}
            rows={Math.min(8, Math.max(2, input.split("\n").length))}
            placeholder="이 논문에 대해 물어보세요"
            aria-label="질문 입력"
            className="max-h-48 min-h-12 flex-1 resize-none bg-transparent text-[15px] leading-6 outline-none placeholder:text-gray-400"
          />
          <button
            type="button"
            title="질문 추천"
            aria-label="질문 추천"
            onClick={() => {
              setRefMenu(null);
              setTips((v) => !v);
            }}
            className={cn("flex size-10 shrink-0 items-center justify-center rounded-full border border-gray-200 text-gray-500 hover:bg-gray-50", tips && "bg-gray-100")}
          >
            <Lightbulb className="size-[18px]" />
          </button>
          {busy ? (
            <button type="button" aria-label="중지" onClick={stop} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gray-900 text-white">
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="전송"
              onClick={() => void send(input, page)}
              disabled={!input.trim()}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gray-900 text-white disabled:bg-gray-100 disabled:text-gray-400"
            >
              <ArrowUp className="size-[18px]" />
            </button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setTips(false);
              if (refMenu) setRefMenu(null);
              else void api.listPapers().then((ps) => setRefMenu(ps.filter((p) => p.id !== paperId && !p.noPdf)));
            }}
            className="flex items-center gap-1.5 rounded-full border border-gray-300 px-3 py-1.5 text-[13px] font-semibold text-gray-700 hover:bg-gray-50"
          >
            <Link2 className="size-3.5" /> 참고 논문 추가
          </button>
          <ModelChip />
          {refPapers.map((r) => (
            <span key={r.id} className="flex max-w-48 items-center gap-1 rounded-full bg-violet-50 py-1 pr-1 pl-2.5 text-[12px] text-violet-800">
              <span className="truncate">{r.title}</span>
              <button type="button" aria-label="참고 논문 빼기" onClick={() => setRefPapers(refPapers.filter((x) => x.id !== r.id))} className="rounded-full p-0.5 hover:bg-violet-100">
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>

        {tips && (
          <div className="absolute right-2 bottom-full left-2 z-30 mb-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-lg">
            <div className="px-2 pb-1 text-xs font-medium text-gray-400">이런 질문은 어때요?</div>
            {suggestions.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  setTips(false);
                  void send(q, page);
                }}
                className="block w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] text-gray-800 hover:bg-gray-100"
              >
                {q}
              </button>
            ))}
          </div>
        )}
        {refMenu && (
          <div className="absolute right-2 bottom-full left-2 z-30 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-gray-200 bg-white p-2 shadow-lg">
            <div className="px-2 pb-1 text-xs font-medium text-gray-400">라이브러리에서 함께 참고할 논문 (최대 3편)</div>
            {refMenu.length === 0 && <p className="px-2 py-2 text-[13px] text-gray-500">라이브러리에 다른 논문이 없어요.</p>}
            {refMenu.map((p) => {
              const on = refPapers.some((r) => r.id === p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={!on && refPapers.length >= 3}
                  onClick={() => setRefPapers(on ? refPapers.filter((r) => r.id !== p.id) : [...refPapers, { id: p.id, title: p.title }])}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-gray-800 hover:bg-gray-100 disabled:opacity-40"
                >
                  <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-violet-600 bg-violet-600 text-white" : "border-gray-300")}>
                    {on && <Check className="size-3" />}
                  </span>
                  <span className="truncate">{p.title}</span>
                  {!p.hasText && <span className="ml-auto shrink-0 text-[11px] text-gray-400">한 번 열어야 사용 가능</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Model chip in the composer (changes the app-wide model, like the header switch). */
function ModelChip() {
  const { settings, update } = useSettings();
  const { state } = useConnectState(false);
  const modelId = settings.provider === "claude" ? settings.claudeModel : settings.codexModel;
  const models = state?.models[settings.provider] ?? [];
  const current = models.find((m) => m.id === modelId) ?? models[0];
  const label = current ? current.label.replace(/^Claude /, "") : settings.provider === "claude" ? "Claude" : "Codex";
  const value = `${settings.provider}:${modelId}`;
  return (
    <label className="relative flex items-center rounded-full border border-gray-300 px-3 py-1.5 text-[13px] font-semibold text-gray-700 hover:bg-gray-50">
      <span>{label}</span>
      <ChevronDown className="ml-1 size-3.5 text-gray-400" />
      <select
        aria-label="채팅 모델"
        value={value}
        onChange={(e) => {
          const [p, ...rest] = e.target.value.split(":");
          const id = rest.join(":");
          update(p === "claude" ? { provider: "claude", claudeModel: id } : { provider: "codex", codexModel: id });
        }}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {!state && <option value={value}>{label}</option>}
        {(["claude", "codex"] as const).map((p) => {
          const name = p === "claude" ? "Claude" : "Codex";
          return (
            <optgroup key={p} label={state?.[p].loggedIn ? name : `${name} (연동 필요)`}>
              <option value={`${p}:`}>{name} · 기본(최신) 모델</option>
              {(state?.models[p] ?? []).map((m) => (
                <option key={m.id} value={`${p}:${m.id}`}>
                  {name} · {m.label.replace(/^Claude /, "")}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
    </label>
  );
}
