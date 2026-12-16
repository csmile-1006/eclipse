"use client";

import { Bug, Check, ExternalLink, Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { recentErrors } from "./errorLog";
import type { ReaderSettings } from "./settings";

interface ReportInfo {
  repo: string;
  label: string;
  gh: boolean;
  diagnostics: { version: string | null; os: string; node: string; ai: string; supervised: boolean };
}

// GitHub's "new issue" link carries the text in the URL, which has a length limit.
const MAX_URL_BODY = 6000;

/**
 * "버그 제보": a GitHub issue on the Eclipse repository. Filed directly when the GitHub CLI is signed in,
 * otherwise GitHub's new-issue page opens with everything filled in.
 */
export function BugReportDialog({ settings, onClose }: { settings: ReaderSettings; onClose: () => void }) {
  const [info, setInfo] = useState<ReportInfo | null>(null);
  const [title, setTitle] = useState("");
  const [what, setWhat] = useState("");
  const [steps, setSteps] = useState("");
  const [withDiag, setWithDiag] = useState(true);
  const [showDiag, setShowDiag] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [errors] = useState(recentErrors);

  useEffect(() => {
    fetch("/api/report", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<ReportInfo>) : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const diagText = useMemo(() => {
    const d = info?.diagnostics;
    const where = window.location.pathname.startsWith("/paper/") ? "리더" : "라이브러리";
    const lines = [
      `- Eclipse: ${d?.version ?? "알 수 없음"}${d?.supervised ? " (eclipse 명령으로 실행)" : ""}`,
      `- 화면: ${where}`,
      `- OS: ${d?.os ?? "?"} · Node ${d?.node ?? "?"}`,
      `- 브라우저: ${navigator.userAgent}`,
      `- AI: ${d?.ai ?? "?"}`,
      `- 설정: ${settings.provider} / ${(settings.provider === "claude" ? settings.claudeModel : settings.codexModel) || "최신 모델"} · 번역 보기 ${settings.translateLayout} · 동시 번역 ${settings.translateConcurrency} · ${settings.theme === "dark" ? "다크" : "라이트"} 모드`,
    ];
    if (errors.length) lines.push("- 최근 오류:", "```", ...errors, "```");
    return lines.join("\n");
  }, [info, settings, errors]);

  const body = useMemo(() => {
    const parts = [`### 무슨 일이 있었나요\n${what.trim() || "_(적지 않음)_"}`];
    if (steps.trim()) parts.push(`### 재현 방법\n${steps.trim()}`);
    if (withDiag) parts.push(`### 진단 정보\n<details><summary>펼치기</summary>\n\n${diagText}\n\n</details>`);
    parts.push("_Eclipse 앱의 버그 제보로 보냄_");
    return parts.join("\n\n");
  }, [what, steps, withDiag, diagText]);

  const repo = info?.repo ?? "wngjs3/eclipse";
  const ready = title.trim().length > 0 && !sending;

  const openOnGitHub = () => {
    const text = body.length > MAX_URL_BODY ? `${body.slice(0, MAX_URL_BODY)}\n\n…(길어서 잘림)` : body;
    const q = new URLSearchParams({ title: title.trim(), body: text, labels: info?.label ?? "app-report" });
    window.open(`https://github.com/${repo}/issues/new?${q}`, "_blank", "noopener");
    setSent("browser");
  };

  const send = async () => {
    if (!info?.gh) return openOnGitHub();
    setSending(true);
    setError(null);
    try {
      const r = await fetch("/api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: title.trim(), body }) });
      const j = (await r.json()) as { url?: string; error?: string };
      if (!r.ok || !j.url) throw new Error(j.error ?? `HTTP ${r.status}`);
      setSent(j.url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const field = "w-full rounded-lg border border-gray-200 px-3 py-2 text-[14px] outline-none focus:border-violet-400";

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/30 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="버그 제보"
        data-bug-dialog
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <Bug className="size-5 text-violet-600" />
          <h2 className="text-lg font-bold">버그 제보</h2>
          <button type="button" aria-label="닫기" onClick={onClose} className="ml-auto rounded-lg p-1.5 text-gray-400 hover:bg-gray-100">
            <X className="size-4" />
          </button>
        </div>

        {sent ? (
          <div className="mt-5 space-y-3 text-[14px]">
            <p className="flex items-center gap-2 font-semibold text-emerald-700">
              <Check className="size-4" /> {sent === "browser" ? "GitHub 창을 열었어요" : "제보했어요. 고마워요!"}
            </p>
            <p className="leading-6 text-gray-600">
              {sent === "browser"
                ? "새 창에서 내용을 확인하고 Submit new issue를 눌러 주세요. 스크린샷은 그 창에 붙여 넣으면 돼요."
                : "스크린샷이 있으면 이슈 페이지에서 댓글로 붙여 넣어 주세요."}
            </p>
            {sent !== "browser" && (
              <a href={sent} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-medium text-violet-700 hover:underline">
                이슈 열기 <ExternalLink className="size-3.5" />
              </a>
            )}
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="rounded-lg bg-gray-900 px-4 py-2 text-[13px] font-semibold text-white hover:bg-black">
                닫기
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-1 text-xs leading-5 text-gray-500">
              <span className="font-mono">{repo}</span> 의 GitHub 이슈로 올라가요. <b>공개</b>되니 논문 내용이나 개인 정보는 적지 마세요.
            </p>
            <label className="mt-4 block text-[13px] font-semibold text-gray-700" htmlFor="br-title">
              제목
            </label>
            <input id="br-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="예: 번역할 때 폴더 목록이 안 불러와져요" className={cn(field, "mt-1.5")} />
            <label className="mt-3 block text-[13px] font-semibold text-gray-700" htmlFor="br-what">
              무슨 일이 있었나요
            </label>
            <textarea id="br-what" value={what} onChange={(e) => setWhat(e.target.value)} rows={4} placeholder="어떤 화면에서, 무엇을 했더니, 어떻게 됐는지" className={cn(field, "mt-1.5 resize-y leading-6")} />
            <label className="mt-3 block text-[13px] font-semibold text-gray-700" htmlFor="br-steps">
              재현 방법 <span className="font-normal text-gray-400">(선택)</span>
            </label>
            <textarea id="br-steps" value={steps} onChange={(e) => setSteps(e.target.value)} rows={2} placeholder="1. 논문 열기  2. 페이지 번역  3. …" className={cn(field, "mt-1.5 resize-y leading-6")} />

            <div className="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-[13px]">
              <div className="flex items-center gap-2">
                <input id="br-diag" type="checkbox" checked={withDiag} onChange={(e) => setWithDiag(e.target.checked)} className="accent-violet-600" />
                <label htmlFor="br-diag" className="text-gray-700">
                  진단 정보 함께 보내기 <span className="text-gray-400">(버전·OS·브라우저·최근 오류{errors.length ? ` ${errors.length}개` : ""})</span>
                </label>
                <button type="button" onClick={() => setShowDiag((v) => !v)} className="ml-auto text-xs text-violet-700 hover:underline">
                  {showDiag ? "접기" : "보기"}
                </button>
              </div>
              {showDiag && <pre className="mt-2 max-h-40 overflow-auto text-[11px] leading-5 whitespace-pre-wrap text-gray-600">{diagText}</pre>}
            </div>

            {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
            <div className="mt-4 flex items-center gap-2">
              <span className="text-xs text-gray-400">{info === null ? "확인 중…" : info.gh ? "GitHub CLI로 바로 올려요" : "GitHub 페이지에서 마저 올려요"}</span>
              <button type="button" onClick={onClose} className="ml-auto rounded-lg border border-gray-300 px-4 py-2 text-[13px] font-medium text-gray-700 hover:bg-gray-50">
                취소
              </button>
              <button
                type="button"
                disabled={!ready}
                onClick={() => void send()}
                className="flex items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-[13px] font-semibold text-white hover:bg-black disabled:opacity-50"
              >
                {sending && <Loader2 className="size-3.5 animate-spin" />}
                {info?.gh ? "제보하기" : "GitHub에서 이어서 쓰기"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
