"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { XStatus, ZoteroStatus } from "@/lib/reader/types";
import { api } from "./client-api";

interface Source<S> {
  status: () => Promise<S>;
  /** Looks for new papers; the server decides whether there is anything to do. */
  sync: () => Promise<S>;
  /** Sent when the link is switched on or off in settings, so an open library follows along. */
  event: string;
}

interface Options<S> {
  auto?: boolean;
  onProgress?: () => void;
  onFinish?: (s: S) => void;
}

/**
 * A place papers come from, and its progress. With `auto`, new papers are fetched when the page opens and
 * whenever you come back to it. `onProgress` runs while papers arrive, `onFinish` once when a sync ends.
 */
function useSync<S extends { running: boolean; done: number }>(source: Source<S>, { auto = false, onProgress, onFinish }: Options<S>) {
  const [status, setStatus] = useState<S | null>(null);
  const callbacks = useRef({ onProgress, onFinish });
  useEffect(() => {
    callbacks.current = { onProgress, onFinish };
  });
  const alive = useRef(true);
  const watching = useRef(false);

  /** Follows a running sync until it ends. */
  const watch = useCallback(
    async (first: S) => {
      setStatus(first);
      if (watching.current || !first.running) return;
      watching.current = true;
      let last = first;
      try {
        while (last.running && alive.current) {
          await new Promise((r) => setTimeout(r, 700));
          const next = await source.status();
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
    },
    [source],
  );

  useEffect(() => {
    alive.current = true;
    const load = () => void (auto ? source.sync() : source.status()).then(watch).catch(() => undefined);
    // A small library may be done before the next question, so show what is there either way.
    const onSwitched = () => {
      callbacks.current.onProgress?.();
      load();
    };
    const onVisible = () => document.visibilityState === "visible" && load();
    load();
    if (auto) {
      window.addEventListener(source.event, onSwitched);
      window.addEventListener("focus", load);
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      alive.current = false;
      window.removeEventListener(source.event, onSwitched);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [auto, source, watch]);

  return { status, watch };
}

const ZOTERO: Source<ZoteroStatus> = { status: api.zotero, sync: () => api.zoteroAction("sync"), event: "eclipse:zotero" };

/** The Zotero link. */
export function useZotero(options: Options<ZoteroStatus> = {}) {
  const { status, watch } = useSync(ZOTERO, options);
  const act = useCallback(
    async (...args: Parameters<typeof api.zoteroAction>) => {
      void watch(await api.zoteroAction(...args));
      if (args[0] !== "sync") window.dispatchEvent(new Event(ZOTERO.event));
    },
    [watch],
  );
  return { status, act };
}

const X: Source<XStatus> = { status: api.x, sync: () => api.xAction("sync"), event: "eclipse:x" };

/** The X bookmarks link. */
export function useXBookmarks(options: Options<XStatus> = {}) {
  const { status, watch } = useSync(X, options);
  const act = useCallback(
    async (...args: Parameters<typeof api.xAction>) => {
      void watch(await api.xAction(...args));
      // Also after "지금 확인": the library behind the settings shows the papers as they arrive.
      window.dispatchEvent(new Event(X.event));
    },
    [watch],
  );
  return { status, act };
}
