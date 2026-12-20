"use client";

import { Bug, Plug, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import type { Provider } from "@/lib/reader/types";
import { ConnectPanel, statusTone, useConnectState } from "./ConnectPanel";
import { SettingsDialog } from "./SettingsDialog";
import { BugReportDialog } from "./BugReportDialog";
import { installErrorLog } from "./errorLog";
import { useSettings } from "./settings";

const LABEL: Record<Provider, string> = { claude: "Claude", codex: "Codex" };
const DOT = { ok: "bg-emerald-500", login: "bg-amber-400", missing: "bg-red-400", unknown: "bg-gray-300" } as const;

/** Claude / Codex switch with connection dots, current model, and the "AI 연동" panel. `tight`: a crowded bar. */
export function ProviderControls({ tight = false }: { tight?: boolean }) {
  const { settings, update } = useSettings();
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  // Keeps the page's recent errors for a bug report.
  useEffect(installErrorLog, []);
  const conn = useConnectState(open || settingsOpen);
  const { state } = conn;

  const modelId = settings.provider === "claude" ? settings.claudeModel : settings.codexModel;
  const models = state?.models[settings.provider] ?? [];
  const model = models.find((m) => m.id === modelId) ?? models[0];
  const needsSetup = state && statusTone(state, settings.provider) !== "ok";

  return (
    <div className="flex items-center gap-1.5">
      <div className="flex rounded-full bg-gray-100 p-0.5 text-xs">
        {(["claude", "codex"] as const).map((p) => (
          <button
            key={p}
            type="button"
            title={settings.provider === p ? `${LABEL[p]} 사용 중` : `${LABEL[p]}로 바꾸기`}
            onClick={() => {
              // On a narrow window only the one in use is shown; clicking it switches to the other.
              const narrow = settings.provider === p && window.matchMedia("(max-width: 1023.98px)").matches;
              update({ provider: narrow ? (p === "claude" ? "codex" : "claude") : p });
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors",
              settings.provider === p ? "bg-white font-semibold text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-800 max-lg:hidden",
            )}
          >
            <span className={cn("size-1.5 rounded-full", DOT[statusTone(state, p)])} />
            {LABEL[p]}
          </button>
        ))}
      </div>
      {model && <span className="max-w-36 truncate text-xs whitespace-nowrap text-gray-500 max-xl:hidden">{model.label.replace(/^Claude /, "")}</span>}
      <button
        type="button"
        title="AI 연동"
        onClick={() => setOpen(true)}
        className={cn(
          "flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium",
          needsSetup ? "bg-amber-50 text-amber-700 hover:bg-amber-100" : "text-gray-600 hover:bg-gray-100",
        )}
      >
        <Plug className="size-3.5" />
        <span className={cn("whitespace-nowrap", needsSetup ? tight && "max-lg:hidden" : "max-2xl:hidden")}>{needsSetup ? "연동 필요" : "AI 연동"}</span>
      </button>
      <button
        type="button"
        title="버그 제보"
        aria-label="버그 제보"
        onClick={() => setReportOpen(true)}
        className={cn("rounded-lg p-1.5 text-gray-500 hover:bg-gray-100", tight && "max-lg:hidden")}
      >
        <Bug className="size-4" />
      </button>
      <button
        type="button"
        title="설정"
        aria-label="설정"
        onClick={() => setSettingsOpen(true)}
        className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100"
      >
        <Settings className="size-4" />
      </button>
      {settingsOpen && <SettingsDialog connect={conn.state} onClose={() => setSettingsOpen(false)} />}
      {reportOpen && <BugReportDialog settings={settings} onClose={() => setReportOpen(false)} />}
      {/* Portal: headers use backdrop-blur, which would trap a fixed overlay inside them. */}
      {open && createPortal(<ConnectPanel conn={conn} onClose={() => setOpen(false)} />, document.body)}
    </div>
  );
}
