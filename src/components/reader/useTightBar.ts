"use client";

import { useEffect, type RefObject } from "react";

const LEVELS = 7;

/**
 * Keeps a toolbar inside its window whatever its width, the language of its labels or the state of its buttons:
 * while it is too wide, the parts marked `tight-1`, then `tight-2`, … are left out (reader.css), least needed first.
 */
export function useTightBar(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const fit = () => {
      const out: number[] = [];
      for (;;) {
        bar.dataset.tight = out.join(" ");
        if (bar.scrollWidth <= bar.clientWidth || out.length === LEVELS) return;
        out.push(out.length + 1);
      }
    };
    fit();
    const size = new ResizeObserver(fit);
    size.observe(bar);
    // A title that loads, a button that gets a label. (Attributes aren't watched: `fit` sets one itself.)
    const content = new MutationObserver(fit);
    content.observe(bar, { childList: true, characterData: true, subtree: true });
    return () => {
      size.disconnect();
      content.disconnect();
    };
  }, [ref]);
}
