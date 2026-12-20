"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { api, HttpError, type ListKind } from "./client-api";

interface Item {
  id: string;
  page: number;
}
interface Unsaved<T> {
  put: T[];
  remove: string[];
}

const PREFIX = "eclipse.unsaved.";
const POLL = 5000;
/** This page's own slot, so two windows on one paper don't overwrite each other's unsaved changes. */
const TAB = Math.random().toString(36).slice(2, 10);
const NONE: never[] = [];

const read = <T>(key: string): Unsaved<T> | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as Unsaved<T> | null;
  } catch {
    return null;
  }
};
const keysFrom = (prefix: string) => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(prefix));
  } catch {
    return [];
  }
};
const gone = (e: unknown) => e instanceof HttpError && e.status === 404;

/** Sends what an earlier visit couldn't (the computer was asleep or out of reach), for any paper. */
export async function sendUnsaved(): Promise<void> {
  for (const key of keysFrom(PREFIX)) {
    const [paperId, kind] = key.slice(PREFIX.length).split(".") as [string, ListKind];
    const left = read<Item>(key);
    if (!left) continue;
    try {
      await api.changeList(paperId, kind, left);
    } catch (e) {
      if (!gone(e)) return; // still out of reach: keep it for the next visit
    }
    localStorage.removeItem(key);
  }
}

/**
 * Highlights or pen strokes of a paper, shared with other devices that have it open. Only what changed here is
 * sent, and what others changed is fetched every few seconds. Changes that can't be sent are kept in this
 * browser and tried again, also after closing the page; `isUnsaved` says that some are waiting.
 *
 * It lives outside React: a pen line redraws the page it is on (`page`), not the whole reader.
 */
export class SharedList<T extends Item> {
  private items: T[] = NONE;
  private pages = new Map<number, T[]>();
  private listeners = new Set<() => void>();
  private put = new Map<string, T>();
  private removed = new Set<string>();
  private version: string | null = null;
  private sending = false;
  private sent = 0; // finished sends, to tell an answer from before one
  private failures = 0;
  private unsaved = false;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private keepTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private paperId: string,
    private kind: ListKind,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  get = () => this.items;
  /** Those on one page; the same array for as long as nothing on that page changes. */
  page = (n: number): T[] => this.pages.get(n) ?? NONE;
  isUnsaved = () => this.unsaved;

  private tell() {
    for (const f of this.listeners) f();
  }
  private show(next: T[]) {
    this.items = next;
    const pages = new Map<number, T[]>();
    for (const i of next) {
      const list = pages.get(i.page);
      if (list) list.push(i);
      else pages.set(i.page, [i]);
    }
    for (const [n, list] of pages) {
      const before = this.pages.get(n);
      if (before?.length === list.length && before.every((i, k) => i === list[k])) pages.set(n, before);
    }
    this.pages = pages;
    this.tell();
  }
  private setUnsaved(v: boolean) {
    if (this.unsaved === v) return;
    this.unsaved = v;
    this.tell();
  }

  /** Adds or replaces items, and removes others. */
  edit = (put: T[], remove: T[] = NONE) => {
    const out = new Set([...put, ...remove].map((i) => i.id));
    for (const i of remove) {
      this.put.delete(i.id);
      this.removed.add(i.id);
    }
    for (const i of put) {
      this.put.set(i.id, i);
      this.removed.delete(i.id);
    }
    const replaced = new Map(put.map((i) => [i.id, i]));
    const next: T[] = [];
    for (const i of this.items) {
      if (!out.has(i.id)) next.push(i);
      else if (replaced.has(i.id)) {
        next.push(replaced.get(i.id)!);
        replaced.delete(i.id);
      }
    }
    this.show([...next, ...replaced.values()]);
    // Storage and network after the line is on the screen.
    this.keepTimer ??= setTimeout(this.keep, 0);
    if (!this.failures) this.later(300);
  };
  /** Replaces the list; what differs from before is saved. */
  change = (next: T[]) => {
    const before = new Map(this.items.map((i) => [i.id, i]));
    const put = next.filter((i) => before.get(i.id) !== i);
    for (const i of next) before.delete(i.id);
    this.edit(put, [...before.values()]);
  };

  private keep = () => {
    if (this.keepTimer) clearTimeout(this.keepTimer);
    this.keepTimer = null;
    const key = `${PREFIX}${this.paperId}.${this.kind}.${TAB}`;
    try {
      if (this.put.size || this.removed.size) localStorage.setItem(key, JSON.stringify({ put: [...this.put.values()], remove: [...this.removed] }));
      else localStorage.removeItem(key);
    } catch {
      /* storage full or blocked: the change is still in memory and on its way */
    }
  };

  private later(ms: number) {
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(this.send, ms);
  }
  private send = async () => {
    if (this.sending || (!this.put.size && !this.removed.size)) return;
    this.sending = true;
    const put = [...this.put.values()];
    const remove = [...this.removed];
    try {
      const { before, after } = await api.changeList(this.paperId, this.kind, { put, remove }).catch((e: unknown) => {
        if (gone(e)) return { before: null, after: null };
        throw e;
      });
      // Nobody else changed it in between: this list is already what the new version says.
      if (before && before === this.version) this.version = after;
      this.failures = 0;
      this.setUnsaved(false);
      // Changed again in the meantime: that newer state still has to go.
      for (const i of put) if (this.put.get(i.id) === i) this.put.delete(i.id);
      for (const id of remove) if (!this.put.has(id)) this.removed.delete(id);
      this.keep();
      if (this.put.size || this.removed.size) this.later(100);
    } catch {
      this.failures++;
      this.setUnsaved(true);
      this.later(Math.min(15_000, 1500 * this.failures));
    } finally {
      this.sent++;
      this.sending = false;
    }
  };

  /** Fetches the list if another device changed it, with this device's unsent changes on top. */
  private refresh = async () => {
    if (this.sending) return;
    const { sent } = this;
    const r = await api.getDocSince<T[]>(this.paperId, this.kind, this.version);
    if (!r || this.sending || this.sent !== sent) return;
    this.version = r.version;
    const mine = new Map(this.put);
    const known = new Map(this.items.map((i) => [i.id, i]));
    const next: T[] = [];
    for (const i of r.value ?? []) {
      if (this.removed.has(i.id)) continue;
      const changed = mine.get(i.id);
      mine.delete(i.id);
      // The object already shown, where it is the same: what is drawn from it needn't be drawn again.
      const old = known.get(i.id);
      next.push(changed ?? (old && (this.kind === "drawings" || JSON.stringify(old) === JSON.stringify(i)) ? old : i));
    }
    this.show([...next, ...mine.values()]);
  };

  /** Loads the list and follows it until the returned function is called. */
  start = () => {
    // What an earlier visit to this paper left behind.
    for (const key of keysFrom(`${PREFIX}${this.paperId}.${this.kind}.`)) {
      const left = read<T>(key);
      for (const i of left?.put ?? []) this.put.set(i.id, i);
      for (const id of left?.remove ?? []) this.removed.add(id);
      localStorage.removeItem(key);
    }
    this.keep();
    const tick = () => void (document.visibilityState === "visible" && this.refresh().catch(() => undefined));
    void this.refresh()
      .catch(() => undefined)
      .then(this.send);
    const poll = setInterval(tick, POLL);
    const leave = () => {
      if (this.keepTimer) this.keep();
      void this.send();
    };
    const onVisible = () => (document.visibilityState === "visible" ? tick() : leave());
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", leave);
    window.addEventListener("focus", tick);
    window.addEventListener("online", this.send);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("focus", tick);
      window.removeEventListener("online", this.send);
      leave();
    };
  };
}

export function useSharedList<T extends Item>(paperId: string, kind: ListKind): SharedList<T> {
  const list = useMemo(() => new SharedList<T>(paperId, kind), [paperId, kind]);
  useEffect(() => list.start(), [list]);
  return list;
}

const nothing = () => NONE;
/** All items; the component is redrawn on every change. */
export const useAll = <T extends Item>(list: SharedList<T>): T[] => useSyncExternalStore(list.subscribe, list.get, nothing);
/** The items of one page; redrawn only when something on that page changes. */
export const useOnPage = <T extends Item>(list: SharedList<T>, n: number): T[] => useSyncExternalStore(list.subscribe, () => list.page(n), nothing);
export const useUnsaved = <T extends Item>(list: SharedList<T>): boolean => useSyncExternalStore(list.subscribe, list.isUnsaved, () => false);
