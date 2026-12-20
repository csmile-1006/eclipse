"use client";

/** How long after the last scroll movement the page counts as at rest. */
const REST = 120;
let last = -Infinity;

/** Called while the pages scroll. */
export const noteScroll = () => void (last = performance.now());

/** Resolves when nothing has scrolled for a moment: for work that would make scrolling stutter. */
export async function untilCalm(): Promise<void> {
  for (let left = REST - (performance.now() - last); left > 0; left = REST - (performance.now() - last)) await new Promise((r) => setTimeout(r, left));
}
