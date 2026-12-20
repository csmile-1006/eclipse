"use client";

import { Bookmark, FileText, Languages, Layers, LibraryBig, Lightbulb, Loader2, Moon, Sigma, Type, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { EXTENSION_ID } from "@/lib/reader/extension-id";
import type { ConnectState, ModelOption, Provider } from "@/lib/reader/types";
import { api } from "./client-api";
import { PROMPT_LIMIT, type PromptPrefs, type ReaderSettings, themeProps, useSettings } from "./settings";
import { UPDATE_INFO_EVENT } from "./UpdateNotice";
import { useXBookmarks, useZotero } from "./useSync";

type Section = "basic" | "display" | "prompts";
type Scope = "off" | "session" | "always";

const LANGS = [
  { value: "한국어", label: "한국어 (Korean)" },
  { value: "English", label: "English" },
  { value: "日本語", label: "日本語 (Japanese)" },
  { value: "简体中文", label: "简体中文 (Chinese)" },
];

// ---- talking to the Eclipse Chrome extension (externally_connectable) ----

interface ExtStatus {
  installed: boolean;
  version?: string;
  autoOpenScope: Scope;
  showButton: boolean;
}

type ChromeRuntime = { sendMessage: (id: string, msg: unknown, cb: (r: unknown) => void) => void; lastError?: unknown };
function extRuntime(): ChromeRuntime | null {
  const w = window as unknown as { chrome?: { runtime?: ChromeRuntime } };
  return w.chrome?.runtime?.sendMessage ? w.chrome.runtime : null;
}
function extSend<T>(msg: unknown): Promise<T | null> {
  return new Promise((resolve) => {
    const rt = extRuntime();
    if (!rt) return resolve(null);
    try {
      rt.sendMessage(EXTENSION_ID, msg, (r) => {
        void rt.lastError; // not installed → lastError is set; treat as null
        resolve((r as T) ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}

export function SettingsDialog({ onClose, connect }: { onClose: () => void; connect: ConnectState | null }) {
  const [section, setSection] = useState<Section>("basic");
  const { settings } = useSettings();
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="설정"
        {...themeProps(settings)}
        className="reader-root flex h-[min(760px,92vh)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center px-7 pt-6 pb-4">
          <h2 className="text-xl font-bold">설정</h2>
          <button type="button" aria-label="닫기" onClick={onClose} className="ml-auto rounded-lg p-1.5 text-gray-400 hover:bg-gray-100">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav className="w-52 shrink-0 space-y-1 border-r border-gray-100 px-3 max-sm:w-32">
            {(
              [
                ["basic", "기본 설정"],
                ["display", "화면 설정"],
                ["prompts", "프롬프트 개인화"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={cn(
                  "block w-full rounded-xl px-4 py-2.5 text-left text-[15px]",
                  section === id ? "bg-gray-100 font-semibold text-gray-900" : "text-gray-500 hover:bg-gray-50",
                )}
              >
                {label}
              </button>
            ))}
            <VersionCheck />
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {section === "basic" && <BasicSection connect={connect} />}
            {section === "display" && <DisplaySection />}
            {section === "prompts" && <PromptsSection onSaved={onClose} />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Current version and a "check for updates now" button (the notice also checks on its own). */
function VersionCheck() {
  const [state, setState] = useState<{ local: string | null; text: string; busy: boolean }>({ local: null, text: "", busy: false });
  useEffect(() => {
    fetch("/api/version", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ local: string | null }>) : null))
      .then((v) => v && setState((s) => ({ ...s, local: v.local })))
      .catch(() => undefined);
  }, []);
  const check = async () => {
    setState((s) => ({ ...s, busy: true, text: "" }));
    try {
      const r = await fetch("/api/version?refresh=1", { cache: "no-store" });
      const v = (await r.json()) as { local: string | null; remote: string | null; updateAvailable: boolean };
      window.dispatchEvent(new CustomEvent(UPDATE_INFO_EVENT, { detail: v }));
      setState({
        local: v.local,
        busy: false,
        text: v.updateAvailable ? "새 버전이 있어요 — 왼쪽 아래 알림을 보세요" : v.remote ? "최신 버전이에요" : "GitHub에 연결하지 못했어요",
      });
    } catch {
      setState((s) => ({ ...s, busy: false, text: "확인하지 못했어요" }));
    }
  };
  return (
    <div className="mt-6 border-t border-gray-100 px-4 pt-4 text-xs text-gray-500">
      <p>
        Eclipse <span className="font-mono">{state.local?.slice(0, 7) ?? "…"}</span>
      </p>
      <button type="button" disabled={state.busy} onClick={() => void check()} className="mt-1.5 font-medium text-violet-700 hover:underline disabled:opacity-50">
        {state.busy ? "확인 중…" : "업데이트 확인"}
      </button>
      {state.text && <p className="mt-1 leading-5">{state.text}</p>}
    </div>
  );
}

function Row({ icon: Icon, title, desc, right, children }: { icon: typeof FileText; title: string; desc?: string; right?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-8 py-6">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-gray-50 text-gray-600">
        <Icon className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3">
          <h3 className="text-[17px] font-semibold">{title}</h3>
          <div className="ml-auto">{right}</div>
        </div>
        {desc && <p className="mt-1 text-sm text-gray-500">{desc}</p>}
        {children && <div className="mt-4">{children}</div>}
      </div>
    </div>
  );
}

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn("relative h-7 w-12 rounded-full transition-colors disabled:opacity-40", on ? "bg-violet-600" : "bg-gray-200")}
    >
      <span className={cn("absolute top-0.5 size-6 rounded-full bg-white shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

function BasicSection({ connect }: { connect: ConnectState | null }) {
  const { settings, update } = useSettings();
  const [ext, setExt] = useState<ExtStatus | null | undefined>(undefined);
  const [scope, setScope] = useState<Exclude<Scope, "off">>("session");

  const refresh = useCallback(() => {
    void extSend<ExtStatus>({ type: "get-settings" }).then((r) => {
      setExt(r);
      if (r && r.autoOpenScope !== "off") setScope(r.autoOpenScope);
    });
  }, []);
  useEffect(refresh, [refresh]);

  const setAuto = async (next: Scope) => {
    await extSend({ type: "set-auto-open", scope: next });
    refresh();
  };
  const autoOn = !!ext && ext.autoOpenScope !== "off";

  const models: { provider: Provider; m: ModelOption }[] = [
    ...(connect?.models.claude ?? []).map((m) => ({ provider: "claude" as const, m })),
    ...(connect?.models.codex ?? []).map((m) => ({ provider: "codex" as const, m })),
  ];
  const current = settings.provider === "claude" ? settings.claudeModel : settings.codexModel;
  const value = `${settings.provider}:${current}`;

  return (
    <div className="divide-y divide-gray-50 pb-6">
      <Row
        icon={FileText}
        title="PDF를 Eclipse로 자동 열기"
        desc={
          ext === undefined
            ? "확장 프로그램 확인 중…"
            : ext === null
              ? "Eclipse 크롬 확장 프로그램을 설치하면 사용할 수 있어요. (README의 '크롬 확장 프로그램 설치' 참고)"
              : "다음에 여는 PDF부터 적용돼요."
        }
        right={<Toggle label="PDF 자동 열기" on={autoOn} disabled={!ext} onChange={(v) => void setAuto(v ? scope : "off")} />}
      >
        {ext && (
          <div className={cn(!autoOn && "opacity-50")}>
            <div className="mb-3 flex items-center gap-3 text-sm text-gray-400">
              적용 기간 <span className="h-px flex-1 bg-gray-100" />
            </div>
            {(
              [
                ["session", "지금 읽는 동안만", "브라우저를 끄기 전까지 모든 PDF를 Eclipse로 열어요."],
                ["always", "앞으로 계속", "직접 끄기 전까지 모든 PDF를 Eclipse로 열어요."],
              ] as const
            ).map(([id, label, desc]) => (
              <label key={id} className="flex cursor-pointer gap-3 py-2">
                <input
                  type="radio"
                  name="auto-scope"
                  checked={scope === id}
                  onChange={() => {
                    setScope(id);
                    if (autoOn) void setAuto(id);
                  }}
                  className="mt-1 size-4 accent-violet-600"
                />
                <span>
                  <span className="block text-[15px] font-medium">{label}</span>
                  <span className="block text-sm text-gray-400">{desc}</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </Row>
      <ZoteroRow />
      <XRow />
      <Row icon={Languages} title="언어" desc="AI 답변·번역·요약에 쓸 언어를 선택하세요.">
        <select
          value={settings.lang}
          onChange={(e) => update({ lang: e.target.value })}
          className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-[15px] outline-none focus:border-violet-400"
        >
          {LANGS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </Row>
      <Row
        icon={Layers}
        title="동시 번역 페이지 수"
        desc="'모든 페이지' 번역 때 몇 페이지를 동시에 번역할지 정해요. 높을수록 빠르지만 구독 사용량을 더 빨리 쓰고 컴퓨터 부담이 커져요."
      >
        <div className="flex items-center gap-4">
          <span className="w-14 text-sm text-gray-500 tabular-nums">{settings.translateConcurrency}페이지</span>
          <input
            type="range"
            min={1}
            max={8}
            step={1}
            value={settings.translateConcurrency}
            onChange={(e) => update({ translateConcurrency: Number(e.target.value) })}
            className="flex-1 accent-violet-600"
            aria-label="동시 번역 페이지 수"
          />
        </div>
      </Row>
      <Row icon={Languages} title="번역용 모델" desc="페이지 번역과 문장 번역에만 쓸 모델이에요. 가볍고 빠른 모델을 고르면 번역이 더 빨라요.">
        <select
          value={settings.translateProvider ? `${settings.translateProvider}:${settings.translateModel}` : "same"}
          onChange={(e) => {
            if (e.target.value === "same") return update({ translateProvider: "", translateModel: "" });
            const [provider, ...rest] = e.target.value.split(":");
            update({ translateProvider: provider as Provider, translateModel: rest.join(":") });
          }}
          className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-[15px] outline-none focus:border-violet-400"
        >
          <option value="same">AI 모델과 같게</option>
          <optgroup label="Claude Code">
            <option value="claude:">자동 · 최신 Claude</option>
            {models
              .filter((x) => x.provider === "claude")
              .map(({ m }) => (
                <option key={m.id} value={`claude:${m.id}`}>
                  {m.label}
                </option>
              ))}
          </optgroup>
          <optgroup label="Codex">
            <option value="codex:">자동 · 최신 Codex</option>
            {models
              .filter((x) => x.provider === "codex")
              .map(({ m }) => (
                <option key={m.id} value={`codex:${m.id}`}>
                  {m.label}
                </option>
              ))}
          </optgroup>
        </select>
        {settings.translateProvider && (
          <label className="mt-3 flex items-center gap-3 text-sm text-gray-600">
            추론 강도
            <select
              value={settings.translateEffort}
              onChange={(e) => update({ translateEffort: e.target.value as ReaderSettings["translateEffort"] })}
              className="flex-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 outline-none"
            >
              <option value="">기본값</option>
              <option value="low">낮음 · 빠름 (번역 추천)</option>
              <option value="medium">보통</option>
              <option value="high">높음</option>
            </select>
          </label>
        )}
        {connect && settings.translateProvider && !connect[settings.translateProvider].loggedIn && (
          <p className="mt-2 text-sm text-amber-600">
            {settings.translateProvider === "claude" ? "Claude Code" : "Codex"}가 아직 연동되지 않았어요. 상단의 &apos;AI 연동&apos;에서 연동해 주세요.
          </p>
        )}
      </Row>
      <Row icon={Lightbulb} title="AI 모델" desc="답변에 사용할 모델을 고르세요. 연동은 상단의 'AI 연동'에서 할 수 있어요.">
        <select
          value={value}
          onChange={(e) => {
            const [provider, ...rest] = e.target.value.split(":");
            const id = rest.join(":");
            update(provider === "claude" ? { provider: "claude", claudeModel: id } : { provider: "codex", codexModel: id });
          }}
          className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-[15px] outline-none focus:border-violet-400"
        >
          <optgroup label="Claude Code">
            <option value="claude:">자동 · 최신 Claude ({connect?.models.claude[0]?.label ?? "Opus"})</option>
            {models
              .filter((x) => x.provider === "claude")
              .map(({ m }) => (
                <option key={m.id} value={`claude:${m.id}`}>
                  {m.label}
                </option>
              ))}
          </optgroup>
          <optgroup label="Codex">
            <option value="codex:">자동 · 최신 Codex{connect?.models.codex[0] ? ` (${connect.models.codex[0].label})` : ""}</option>
            {models
              .filter((x) => x.provider === "codex")
              .map(({ m }) => (
                <option key={m.id} value={`codex:${m.id}`}>
                  {m.label}
                </option>
              ))}
          </optgroup>
        </select>
        {connect && !connect[settings.provider].loggedIn && (
          <p className="mt-2 text-sm text-amber-600">
            {settings.provider === "claude" ? "Claude Code" : "Codex"}가 아직 연동되지 않았어요. 상단의 &apos;AI 연동&apos;에서 연동해 주세요.
          </p>
        )}
      </Row>
    </div>
  );
}

/** Switches the link to the Zotero library on this computer on and off. */
function ZoteroRow() {
  const { status: z, act } = useZotero();
  const [dir, setDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (...args: Parameters<typeof act>) => {
    setBusy(true);
    setError(null);
    try {
      await act(...args);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const problem = error ?? z?.error;
  return (
    <Row
      icon={LibraryBig}
      title="Zotero 연동"
      desc="Zotero의 논문을 PDF·서지정보·하이라이트·노트까지 컬렉션 그대로 가져오고, 새로 추가한 논문도 라이브러리를 열 때마다 자동으로 가져와요. Zotero의 파일은 읽기만 하고 바꾸지 않아요."
      right={
        <Toggle
          label="Zotero 연동"
          on={!!z?.enabled}
          disabled={!z || busy || (!z.found && !z.enabled)}
          onChange={(v) => void run(v ? "connect" : "disconnect")}
        />
      }
    >
      {z?.enabled && (
        <div className="space-y-1 text-sm text-gray-500" data-zotero-status>
          <p className="flex items-center gap-2">
            {z.running ? (
              <>
                <Loader2 className="size-4 animate-spin" /> {z.total ? `가져오는 중 ${z.done}/${z.total}` : "확인하는 중…"}
              </>
            ) : (
              <>
                논문 {z.linked}편 연동됨
                {z.lastSync && <span className="text-gray-400">· 마지막 동기화 {new Date(z.lastSync).toLocaleString("ko-KR")}</span>}
                <button type="button" disabled={busy} onClick={() => void run("sync", { force: true })} className="font-medium text-violet-700 hover:underline disabled:opacity-50">
                  지금 동기화
                </button>
              </>
            )}
          </p>
          <p className="truncate font-mono text-xs text-gray-400">{z.dir}</p>
          {z.missing > 0 && <p>{z.missing}편은 PDF가 이 컴퓨터에 없어서 서지정보만 가져왔어요. Zotero에서 PDF를 내려받으면 자동으로 채워져요.</p>}
        </div>
      )}
      {z && !z.found && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (dir.trim()) void run("connect", { dir });
          }}
        >
          <p className="mb-2 text-sm text-gray-500">
            Zotero 데이터 폴더를 찾지 못했어요. Zotero 설정 → 고급 → 파일 및 폴더의 <b>데이터 디렉토리 위치</b>를 입력해 주세요.
          </p>
          <div className="flex gap-2">
            <input
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              placeholder="예: ~/Zotero"
              aria-label="Zotero 데이터 폴더"
              className="min-w-0 flex-1 rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm outline-none focus:border-violet-400"
            />
            <button type="submit" disabled={busy || !dir.trim()} className="rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
              연동
            </button>
          </div>
        </form>
      )}
      {problem && <p className="mt-2 text-sm text-red-600">{problem}</p>}
    </Row>
  );
}

const linkClass = "font-medium text-violet-700 hover:underline disabled:opacity-50";

function XRow() {
  const { status: x, act } = useXBookmarks();
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const run = async (what: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const problem = error ?? x?.error;
  return (
    <Row
      icon={Bookmark}
      title="X 북마크 연동"
      desc="X(트위터)에서 북마크한 글 속 arXiv 논문을 찾아 PDF째 라이브러리에 넣어요. 라이브러리를 열 때마다 새 북마크를 자동으로 확인하고, X에는 아무것도 쓰지 않아요."
      right={
        x?.connected && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => act("disconnect"))}
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50"
          >
            연결 끊기
          </button>
        )
      }
    >
      {x?.connected && (
        <div className="space-y-2 text-sm text-gray-500" data-x-status>
          <p className="flex flex-wrap items-center gap-2">
            {x.running ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {x.phase === "bookmarks" ? `북마크 읽는 중${x.read ? ` ${x.read}개` : "…"}` : `논문 가져오는 중 ${x.done}/${x.total}`}
              </>
            ) : (
              <>
                {x.username && <b className="font-medium text-gray-700">@{x.username}</b>}
                북마크 {x.posts}개에서 논문 {x.papers}편
                {x.lastSync && <span className="text-gray-400">· 마지막 확인 {new Date(x.lastSync).toLocaleString("ko-KR")}</span>}
                <button type="button" disabled={busy} onClick={() => void run(() => act("sync", true))} className={linkClass}>
                  지금 확인
                </button>
              </>
            )}
          </p>
          {!x.running && x.waiting > 0 && <p>{x.waiting}편은 아직 PDF를 받지 못했어요. 다음에 확인할 때 다시 시도해요.</p>}
          {x.noLink.length > 0 && (
            <details>
              <summary className="cursor-pointer">arXiv 링크를 찾지 못한 글 {x.noLink.length}개</summary>
              <p className="mt-2 text-xs text-gray-400">링크가 답글이나 이미지에만 있을 수 있어요. 글을 열어 확인하고, 논문 링크는 라이브러리 위쪽 칸에 붙여넣으세요.</p>
              <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto rounded-xl border border-gray-100 p-3">
                {x.noLink.map((p) => (
                  <li key={p.id} className="truncate">
                    <a href={`https://x.com/i/status/${p.id}`} target="_blank" rel="noreferrer" className="hover:text-violet-700 hover:underline">
                      {p.text || "(글 없이 이미지·링크만 있는 글)"}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {x && !x.connected && (
        <form
          className="text-sm text-gray-500"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              window.location.href = (await api.xConnect(clientId)).url;
            });
          }}
        >
          <ol className="list-decimal space-y-1.5 pl-5 leading-6">
            <li>
              <a href="https://console.x.com" target="_blank" rel="noreferrer" className={linkClass}>
                X 개발자 콘솔
              </a>
              에 북마크를 쓰는 X 계정으로 로그인해 앱을 만들고 크레딧을 충전해요. 본인 북마크는 1,000개를 읽는 데 약 $1예요.
            </li>
            <li>
              앱의 사용자 인증(OAuth 2.0) 설정에서 권한은 <b>Read</b>, 앱 종류는 <b>Native App</b>으로 고르고, Callback URL에 아래 주소를 넣어요.
              <span className="mt-1 flex items-center gap-2">
                <code className="min-w-0 truncate rounded bg-gray-50 px-2 py-0.5 font-mono text-xs text-gray-700">{x.callback}</code>
                <button
                  type="button"
                  className={linkClass}
                  onClick={() => void navigator.clipboard.writeText(x.callback).then(() => setCopied(true), () => setError("주소를 복사하지 못했어요. 직접 선택해 복사해 주세요."))}
                >
                  {copied ? "복사됨" : "복사"}
                </button>
              </span>
            </li>
            <li>앱의 OAuth 2.0 Client ID를 붙여넣고 연결해요. Client Secret은 필요 없어요.</li>
          </ol>
          <div className="mt-3 flex gap-2">
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="OAuth 2.0 Client ID"
              aria-label="X OAuth 2.0 Client ID"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm outline-none focus:border-violet-400"
            />
            <button type="submit" disabled={busy || !clientId.trim()} className="rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
              X에 연결
            </button>
          </div>
        </form>
      )}
      {problem && <p className="mt-2 text-sm text-red-600">{problem}</p>}
    </Row>
  );
}

function DisplaySection() {
  const { settings, update } = useSettings();
  return (
    <div className="divide-y divide-gray-50 pb-6">
      <Row
        icon={Moon}
        title="다크 모드"
        desc="Eclipse 화면을 어둡게 바꿔요. (PDF 페이지는 원본 색 그대로 보여요)"
        right={<Toggle label="다크 모드" on={settings.theme === "dark"} onChange={(v) => update({ theme: v ? "dark" : "light" })} />}
      />
      <Row icon={Type} title="글꼴 크기" desc="AI 답변·요약·채팅의 글꼴 크기를 조절하세요.">
        <FontSlider value={settings.fontSize} onChange={(n) => update({ fontSize: n })} />
        <div className="mt-5 rounded-xl border border-gray-100 bg-gray-50 p-5">
          <div className="flex items-center gap-3">
            <div>
              <p className="text-[15px] font-semibold">페이지 번역 별도 크기</p>
              <p className="mt-0.5 text-sm text-gray-500">페이지 번역에서 별도의 글꼴 크기를 사용합니다.</p>
            </div>
            <div className="ml-auto">
              <Toggle label="페이지 번역 별도 크기" on={settings.separateTranslationSize} onChange={(v) => update({ separateTranslationSize: v })} />
            </div>
          </div>
          {settings.separateTranslationSize && (
            <div className="mt-4">
              <FontSlider value={settings.translationFontSize} onChange={(n) => update({ translationFontSize: n })} />
            </div>
          )}
        </div>
      </Row>
      <Row icon={Sigma} title="수학 구분 기호" desc="수식을 복사할 때 사용할 구분 기호 형식을 선택하세요.">
        <div className="space-y-2.5">
          {(
            [
              ["bracket", "bracket", "\\(, \\), \\[, \\]"],
              ["dollar", "dollar", "$, $$"],
              ["none", "none", ""],
            ] as const
          ).map(([id, label, hint]) => (
            <label
              key={id}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3.5",
                settings.mathCopy === id ? "border-violet-300 bg-violet-50/40" : "border-gray-200",
              )}
            >
              <input
                type="radio"
                name="math-copy"
                checked={settings.mathCopy === id}
                onChange={() => update({ mathCopy: id as ReaderSettings["mathCopy"] })}
                className="size-4 accent-violet-600"
              />
              <span className="text-[15px]">{label}</span>
              {hint && <code className="ml-auto rounded-md bg-gray-100 px-2 py-1 text-xs text-gray-600">{hint}</code>}
            </label>
          ))}
        </div>
      </Row>
    </div>
  );
}

function FontSlider({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center gap-4">
      <span className="w-12 text-sm text-gray-500 tabular-nums">{value}px</span>
      <input
        type="range"
        min={12}
        max={24}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 accent-violet-600"
        aria-label="글꼴 크기"
      />
    </div>
  );
}

const PROMPT_FIELDS: { key: keyof PromptPrefs; title: string; chips?: string[]; placeholder: string }[] = [
  { key: "system", title: "시스템 프롬프트", chips: ["전체"], placeholder: "AI를 공부하는 컴퓨터공학과 학생입니다. 이론과 실제 구현을 함께 살피며 논문을 읽을 수 있도록 도와주세요" },
  { key: "explain", title: "설명 기능 프롬프트", chips: ["수식", "그림(figure)", "문단", "문장"], placeholder: "수식과 알고리즘은 직관을 먼저 설명하고 코드 구현과 연결해주세요" },
  { key: "keywords", title: "키워드 사전 프롬프트", placeholder: "영문 용어와 약어는 유지하고 논문에서 쓰인 의미를 설명해주세요" },
  { key: "tldr", title: "핵심 3줄 프롬프트", placeholder: "해결하려는 문제, 핵심 방법, 주요 결과를 한 줄씩 정리해주세요" },
  { key: "summary", title: "상세 요약 프롬프트", placeholder: "모델 구조, 학습 방법, 실험 설정, 결과와 한계를 중심으로 정리해주세요" },
];

function PromptsSection({ onSaved }: { onSaved: () => void }) {
  const { settings, update } = useSettings();
  const [draft, setDraft] = useState<PromptPrefs>(settings.prompts);
  const dirty = PROMPT_FIELDS.some((f) => draft[f.key] !== settings.prompts[f.key]);
  return (
    <div className="flex min-h-full flex-col">
      <div className="flex-1 space-y-7 px-8 pt-2 pb-8">
        <p className="text-[15px] text-gray-500">말투부터 배경지식·전문성·관심사까지, AI가 나에게 맞춰 답하도록 지시할 수 있어요.</p>
        {PROMPT_FIELDS.map((f) => (
          <div key={f.key}>
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              <h3 className="text-[17px] font-semibold">{f.title}</h3>
              {f.chips?.map((c) => (
                <span key={c} className={cn("rounded-full px-2.5 py-0.5 text-xs", c === "전체" ? "bg-blue-50 font-semibold text-blue-600" : "bg-gray-100 text-gray-600")}>
                  {c}
                </span>
              ))}
            </div>
            <textarea
              value={draft[f.key]}
              maxLength={PROMPT_LIMIT}
              onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              placeholder={f.placeholder}
              rows={3}
              className="w-full resize-y rounded-xl border border-gray-200 px-4 py-3 text-[15px] leading-6 outline-none placeholder:text-gray-400 focus:border-violet-400"
            />
            <p className="mt-1 text-right text-sm text-gray-400 tabular-nums">
              {draft[f.key].length} / {PROMPT_LIMIT}
            </p>
          </div>
        ))}
      </div>
      <div className="sticky bottom-0 flex justify-end border-t border-gray-100 bg-white px-8 py-4">
        <button
          type="button"
          disabled={!dirty}
          onClick={() => {
            update({ prompts: draft });
            onSaved();
          }}
          className="rounded-xl bg-[#1e1b4b] px-8 py-3 text-[15px] font-semibold text-white disabled:bg-gray-400"
        >
          저장
        </button>
      </div>
    </div>
  );
}
