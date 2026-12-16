"use client";

import { ArrowUpCircle, Check, ChevronDown, Copy, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

interface VersionInfo {
  local: string | null;
  remote: string | null;
  updateAvailable: boolean;
  behindBy: number | null;
  changes: string[];
  canSelfUpdate: boolean;
  lastUpdate: { ok: boolean; error?: string; at: string } | null;
}

const DISMISS_KEY = "eclipse.update.dismissed";
const CHECK_EVERY = 15 * 60_000;
/** Settings → "업데이트 확인" sends the fresh result here so the notice shows right away. */
export const UPDATE_INFO_EVENT = "eclipse:update-info";

const getVersion = (refresh = false) =>
  fetch(`/api/version${refresh ? "?refresh=1" : ""}`, { cache: "no-store" }).then((r) =>
    r.ok ? (r.json() as Promise<VersionInfo>) : null,
  );

function dismissed(remote: string | null) {
  try {
    return !!remote && localStorage.getItem(DISMISS_KEY) === remote;
  } catch {
    return false;
  }
}

/** "A new version is out" toast: one-click update when started with `eclipse`, else the command to run. */
export function UpdateNotice() {
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<"idle" | "updating" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    let last = 0;
    const check = () => {
      last = Date.now();
      void getVersion()
        .then((v) => alive && v && setInfo(v))
        .catch(() => undefined);
    };
    check();
    const t = setInterval(check, CHECK_EVERY);
    // Coming back to Eclipse (another tab, another app) checks again, at most every 5 minutes.
    const onVisible = () => document.visibilityState === "visible" && Date.now() - last > 5 * 60_000 && check();
    const onInfo = (e: Event) => {
      const v = (e as CustomEvent<VersionInfo>).detail;
      try {
        localStorage.removeItem(DISMISS_KEY);
      } catch {
        /* ignore */
      }
      setHidden(false);
      setInfo(v);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener(UPDATE_INFO_EVENT, onInfo);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener(UPDATE_INFO_EVENT, onInfo);
    };
  }, []);

  // While updating, wait for the restarted server and reload once it runs a different version.
  useEffect(() => {
    if (phase !== "updating" || !info) return;
    const started = Date.now();
    const t = setInterval(() => {
      void getVersion(true)
        .then((v) => {
          if (!v) return;
          if (v.local !== info.local) window.location.reload();
          else if (v.lastUpdate && !v.lastUpdate.ok && Date.parse(v.lastUpdate.at) > started - 5000) {
            setPhase("failed");
            setError(v.lastUpdate.error ?? "업데이트하지 못했어요.");
          }
        })
        .catch(() => undefined); // server is restarting
      if (Date.now() - started > 10 * 60_000) {
        setPhase("failed");
        setError("시간이 너무 오래 걸려요. 터미널 창의 메시지를 확인해 주세요.");
      }
    }, 3000);
    return () => clearInterval(t);
  }, [phase, info]);

  if (!info?.updateAvailable || hidden || (phase === "idle" && dismissed(info.remote))) return null;

  const updateNow = async () => {
    setError(null);
    const r = await fetch("/api/version", { method: "POST" }).catch(() => null);
    if (r?.ok) setPhase("updating");
    else {
      const body = (await r?.json().catch(() => null)) as { error?: string } | null;
      setPhase("failed");
      setError(body?.error ?? "업데이트를 시작하지 못했어요.");
    }
  };

  const later = () => {
    try {
      if (info.remote) localStorage.setItem(DISMISS_KEY, info.remote);
    } catch {
      /* private mode: hide for this page only */
    }
    setHidden(true);
  };

  const copyCmd = () =>
    void navigator.clipboard.writeText("eclipse update").then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });

  return (
    <div
      role="status"
      data-update-notice
      className="fixed bottom-4 left-4 z-[70] w-[340px] max-w-[calc(100vw-32px)] rounded-2xl border border-violet-200 bg-white p-3.5 text-[13px] text-gray-800 shadow-[0_16px_48px_-12px_rgba(76,29,149,0.35)]"
    >
      <div className="flex items-start gap-2.5">
        <ArrowUpCircle className="mt-0.5 size-5 shrink-0 text-violet-600" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {phase === "updating" ? "업데이트하는 중이에요…" : "새 버전이 나왔어요"}
            {phase !== "updating" && info.behindBy ? (
              <span className="ml-1.5 text-xs font-normal text-gray-400">변경 {info.behindBy}개</span>
            ) : null}
          </p>
          <p className="mt-0.5 text-xs leading-5 text-gray-500">
            {phase === "updating"
              ? "새 버전을 받아 다시 준비하고 있어요(1~2분). 끝나면 이 페이지가 저절로 새로고침돼요."
              : info.canSelfUpdate
                ? "지금 업데이트하면 최신 버전을 받아 Eclipse를 다시 시작해요. 논문과 기록은 그대로예요."
                : "터미널에서 아래 명령을 실행한 뒤 Eclipse를 다시 켜 주세요."}
          </p>
        </div>
        {phase !== "updating" && (
          <button type="button" aria-label="닫기" onClick={later} className="rounded-md p-0.5 text-gray-400 hover:bg-gray-100">
            <X className="size-4" />
          </button>
        )}
      </div>

      {info.changes.length > 0 && phase !== "updating" && (
        <div className="mt-2 pl-7.5">
          <button type="button" onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 text-xs text-violet-700 hover:underline" aria-expanded={open}>
            바뀐 점 보기 <ChevronDown className={cn("size-3.5 transition", open && "rotate-180")} />
          </button>
          {open && (
            <ul className="mt-1.5 max-h-40 list-disc space-y-0.5 overflow-auto pl-4 text-xs leading-5 text-gray-600">
              {info.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error && <p className="mt-2 pl-7.5 text-xs leading-5 text-red-600">{error}</p>}

      <div className="mt-3 flex items-center gap-2 pl-7.5">
        {phase === "updating" ? (
          <span className="flex items-center gap-1.5 text-xs text-gray-500">
            <Loader2 className="size-3.5 animate-spin" /> 다시 시작하길 기다리는 중…
          </span>
        ) : info.canSelfUpdate && phase !== "failed" ? (
          <>
            <button type="button" onClick={() => void updateNow()} className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700">
              지금 업데이트
            </button>
            <button type="button" onClick={later} className="rounded-lg px-2.5 py-1.5 text-xs text-gray-500 hover:bg-gray-100">
              나중에
            </button>
          </>
        ) : (
          <button type="button" onClick={copyCmd} className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 font-mono text-xs hover:bg-gray-100">
            eclipse update
            {copied ? <Check className="size-3.5 text-green-600" /> : <Copy className="size-3.5 text-gray-400" />}
          </button>
        )}
      </div>
    </div>
  );
}
