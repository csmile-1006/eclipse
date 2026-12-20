"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Effort, HighlightColor, Provider } from "@/lib/reader/types";
import { DEFAULT_TOOL, type DrawTool } from "./Drawing";

/** dual = translated page beside the original, only = translated pages, side = sentence-linked text. */
export type AutoHighlightSet = "basic" | "spread" | "stroke";

export type TranslateLayout = "dual" | "only" | "side";

export interface ReaderSettings {
  provider: Provider;
  claudeModel: string; // "" = newest (server picks Opus 5.5)
  codexModel: string; // "" = newest in Codex's own catalog
  claudeEffort: Effort | "";
  codexEffort: Effort | "";
  lang: string;
  panelPosition: "right" | "bottom";
  /** Reader's left panel (내 자료·목차) open. */
  leftPanel: boolean;
  panelWidth: number; // px, when on the right
  panelHeight: number; // px, when at the bottom
  theme: "light" | "dark";
  fontSize: number; // AI answers, summaries, chat
  translateConcurrency: number; // pages translated at the same time (1–8)
  autoTranslate: boolean; // translate pages automatically as they come into view (translation mode)
  lastHighlightColor: HighlightColor;
  /** Pen, marker or underline picked last. */
  drawTool: DrawTool;
  autoHighlight: boolean;
  /** AI highlight look: light fill, marker band, or underline stroke. */
  autoHighlightSet: AutoHighlightSet;
  /** Show AI highlights on the page (the 주석 panel toggle); generation is `autoHighlight`. */
  autoHighlightShow: boolean;
  /** AI highlight categories shown (주석 panel filters). */
  autoKinds: ("novelty" | "method" | "result")[];
  /** Show the category label next to AI highlights on the page. */
  autoLabels: boolean;
  translateLayout: TranslateLayout;
  /** Separate engine for translation; provider "" = same as the main AI model. */
  translateProvider: Provider | "";
  translateModel: string; // "" = newest for that provider
  translateEffort: Effort | "";
  separateTranslationSize: boolean;
  translationFontSize: number;
  mathCopy: "bracket" | "dollar" | "none";
  prompts: PromptPrefs;
}

export interface PromptPrefs {
  system: string;
  explain: string;
  keywords: string;
  tldr: string;
  summary: string;
}

export const PROMPT_LIMIT = 4000;

const DEFAULTS: ReaderSettings = {
  provider: "claude",
  claudeModel: "",
  codexModel: "",
  claudeEffort: "",
  codexEffort: "",
  lang: "한국어",
  panelPosition: "right",
  leftPanel: true,
  panelWidth: 420,
  panelHeight: 380,
  theme: "light",
  fontSize: 15,
  translateConcurrency: 8,
  autoTranslate: false,
  lastHighlightColor: "yellow",
  drawTool: DEFAULT_TOOL,
  autoHighlight: false,
  autoHighlightSet: "spread",
  autoHighlightShow: true,
  autoKinds: ["novelty", "method", "result"],
  autoLabels: false,
  translateLayout: "dual",
  translateProvider: "",
  translateModel: "",
  translateEffort: "",
  separateTranslationSize: true,
  translationFontSize: 16,
  mathCopy: "dollar",
  prompts: { system: "", explain: "", keywords: "", tldr: "", summary: "" },
};
const KEY = "eclipse-settings";

const Ctx = createContext<{ settings: ReaderSettings; update: (p: Partial<ReaderSettings>) => void } | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULTS);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<ReaderSettings>;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage after mount
        setSettings({ ...DEFAULTS, ...saved, prompts: { ...DEFAULTS.prompts, ...(saved.prompts ?? {}) } });
      }
    } catch {
      /* storage unavailable */
    }
  }, []);
  const update = useCallback((p: Partial<ReaderSettings>) => {
    setSettings((s) => {
      const next = { ...s, ...p };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);
  // On <body> too, so dialogs and notices rendered outside the app root (portals) follow the theme.
  useEffect(() => {
    document.body.dataset.theme = settings.theme;
  }, [settings.theme]);
  return <Ctx.Provider value={{ settings, update }}>{children}</Ctx.Provider>;
}

export function useSettings() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSettings outside SettingsProvider");
  return v;
}

/**
 * Provider, model, effort and the user's personal prompts to send with an AI request.
 * Empty values mean "newest / CLI default".
 */
export function engineFor(s: ReaderSettings): {
  provider: Provider;
  model?: string;
  effort?: Effort;
  custom?: { system?: string; explain?: string; keywords?: string; tldr?: string; summary?: string };
} {
  const model = (s.provider === "claude" ? s.claudeModel : s.codexModel).trim() || undefined;
  const effort = (s.provider === "claude" ? s.claudeEffort : s.codexEffort) || undefined;
  const custom = Object.fromEntries(Object.entries(s.prompts).filter(([, v]) => v.trim())) as ReaderSettings["prompts"];
  return { provider: s.provider, model, effort, custom: Object.keys(custom).length ? custom : undefined };
}

/** Engine for page / selection translation: the separate translation model if one is set. */
export function translationEngineFor(s: ReaderSettings): ReturnType<typeof engineFor> {
  const base = engineFor(s);
  if (!s.translateProvider) return base;
  return {
    ...base,
    provider: s.translateProvider,
    model: s.translateModel.trim() || undefined,
    effort: s.translateEffort || undefined,
  };
}

/** Theme + font-size attributes for an Eclipse root element. */
export function themeProps(s: ReaderSettings): { "data-theme": ReaderSettings["theme"]; style: React.CSSProperties } {
  return { "data-theme": s.theme, style: { "--answer-font": `${s.fontSize}px` } as React.CSSProperties };
}

/** Converts $…$ / $$…$$ math in copied text to the delimiter style chosen in settings. */
export function formatMathForCopy(text: string, style: ReaderSettings["mathCopy"]): string {
  if (style === "dollar") return text;
  const display = (m: string) => (style === "bracket" ? `\\[${m}\\]` : m);
  const inline = (m: string) => (style === "bracket" ? `\\(${m}\\)` : m);
  return text.replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => display(m)).replace(/(?<![\\$])\$([^$\n]+?)\$/g, (_, m: string) => inline(m));
}
