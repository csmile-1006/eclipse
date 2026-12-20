"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ZoteroStatus } from "@/lib/reader/types";
import { api } from "./client-api";

/** Sent when the link is switched on or off in settings, so an open library follows along. */
const ZOTERO_EVENT = "eclipse:zotero";

type Action = Parameters<typeof api.zoteroAction>[0];

/**
 * The Zotero link and its progress. With `auto`, new papers are fetched when the page opens and
 * whenever you come back to it. `onProgress` runs while papers arrive, `onFinish` once when a sync ends.
 */
export function useZotero({ auto = false, onProgress, onFinish }: { auto?: boolean; onProgress?: () => void; onFinish?: (s: ZoteroStatus) => void } = {}) {
  const [status, setStatus] = useState<ZoteroStatus | null>(null);
  const callbacks = useRef({ onProgress, onFinish });
  useEffect(() => {
    callbacks.current = { onProgress, onFinish };
  });
  const alive = useRef(true);
  const watching = useRef(false);

  /** Follows a running sync until it ends. */
  const watch = useCallback(async (first: ZoteroStatus) => {
    setStatus(first);
    if (watching.current || !first.running) return;
    watching.current = true;
    let last = first;
    try {
      while (last.running && alive.current) {
        await new Promise((r) => setTimeout(r, 700));
        const next = await api.zotero();
        if (!alive.current) return;
        if (next.running && next.done > last.done) callbacks.current.onProgress?.();
        setStatus(next);
        last = next;
      }
      if (alive.current) callbacks.current.onFinish?.(last);
    } catch {
      /* the server went away; the next visit asks again */
    } finally {
      watching.current = false;
    }
  }, []);

  const act = useCallback(
    async (action: Action, extra?: { dir?: string; force?: boolean }) => {
      const s = await api.zoteroAction(action, extra);
      void watch(s);
      if (action !== "sync") window.dispatchEvent(new Event(ZOTERO_EVENT));
    },
    [watch],
  );

  useEffect(() => {
    alive.current = true;
    const load = () => void (auto ? api.zoteroAction("sync") : api.zotero()).then(watch).catch(() => undefined);
    // A small library may be done before the next question, so show what is there either way.
    const onSwitched = () => {
      callbacks.current.onProgress?.();
      load();
    };
    const onVisible = () => document.visibilityState === "visible" && load();
    load();
    if (auto) {
      window.addEventListener(ZOTERO_EVENT, onSwitched);
      window.addEventListener("focus", load);
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      alive.current = false;
      window.removeEventListener(ZOTERO_EVENT, onSwitched);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [auto, watch]);

  return { status, act };
}
