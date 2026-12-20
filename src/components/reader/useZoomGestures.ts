"use client";

import { useEffect, useRef } from "react";
import { penActive } from "./Drawing";

export const MIN_SCALE = 0.4;
export const MAX_SCALE = 4;
const clamp = (v: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, v));

/**
 * Pinch-to-zoom for the page scroller: trackpad pinch (Chrome/Edge/Firefox send ctrl+wheel),
 * Safari gesture events, and two-finger touch. While the fingers move the pages are scaled with a
 * CSS transform (cheap); when the gesture settles the real scale is committed and the point under
 * the fingers stays in place. One finger scrolls up and down (the browser does that) or, where the pages are
 * wider than the screen, sideways: one or the other, so a page doesn't swing while reading down. The touch listeners
 * are passive (what the browser may do itself is said by `touch-action`): otherwise every scroll waits for scripts.
 */
export function useZoomGestures(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  contentRef: React.RefObject<HTMLDivElement | null>,
  scale: number,
  commit: (next: number) => void,
  enabled: boolean,
) {
  const scaleRef = useRef(scale);
  const commitRef = useRef(commit);
  useEffect(() => {
    scaleRef.current = scale;
    commitRef.current = commit;
  });

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !enabled) return;
    let k = 1; // live factor during the gesture
    let anchor = { x: 0, y: 0 }; // pointer position inside the scroller viewport
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active = false;

    const apply = () => {
      const content = contentRef.current;
      if (!content) return;
      const ox = scroller.scrollLeft + anchor.x - content.offsetLeft;
      const oy = scroller.scrollTop + anchor.y - content.offsetTop;
      content.style.transformOrigin = `${ox}px ${oy}px`;
      content.style.transform = `scale(${k})`;
      content.style.willChange = "transform";
    };

    const finish = () => {
      timer = null;
      const content = contentRef.current;
      const base = scaleRef.current;
      const next = Math.round(clamp(base * k) * 100) / 100;
      const ratio = next / base;
      const top = (scroller.scrollTop + anchor.y) * ratio - anchor.y;
      const left = (scroller.scrollLeft + anchor.x) * ratio - anchor.x;
      if (content) {
        content.style.transform = "";
        content.style.willChange = "";
      }
      k = 1;
      active = false;
      if (next !== base) {
        commitRef.current(next);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            scroller.scrollTop = Math.max(0, top);
            scroller.scrollLeft = Math.max(0, left);
          }),
        );
      }
    };

    const step = (factor: number, clientX: number, clientY: number, settleMs: number) => {
      const r = scroller.getBoundingClientRect();
      if (!active) {
        anchor = { x: clientX - r.left, y: clientY - r.top };
        active = true;
      }
      const base = scaleRef.current;
      k = clamp(base * k * factor) / base;
      apply();
      if (timer) clearTimeout(timer);
      timer = setTimeout(finish, settleMs);
    };

    // Trackpad pinch → wheel with ctrlKey (Chrome/Edge/Firefox), also Ctrl+mouse wheel.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // Trackpad pinch sends small deltas; a mouse-wheel notch is ~100px, so cap each event (≈ ±28%).
      const dy = Math.max(-25, Math.min(25, e.deltaMode === 1 ? e.deltaY * 5 : e.deltaY));
      step(Math.exp(-dy * 0.01), e.clientX, e.clientY, 180);
    };

    // Safari (macOS) trackpad pinch. An iPad reports the same pinch as touches, below.
    let gestureStart = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStart = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale: number; clientX: number; clientY: number };
      step(ge.scale / gestureStart, ge.clientX, ge.clientY, 220);
      gestureStart = ge.scale;
    };

    // Two-finger touch pinch (tablets, touch screens).
    let lastDist = 0;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    let drag: { x: number; y: number; sideways: boolean | null } | null = null;
    const onTouchStart = (e: TouchEvent) => {
      const drawing = (e.target as Element).closest?.("[data-drawing].touch-none"); // the finger writes
      drag = e.touches.length === 1 && !penActive() && !drawing && getComputedStyle(scroller).overflowX !== "hidden" ? { x: e.touches[0].clientX, y: e.touches[0].clientY, sideways: null } : null;
      // The pen and the hand resting beside it are no pinch.
      if (e.touches.length === 2 && !penActive()) lastDist = dist(e.touches);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (drag && e.touches.length === 1) {
        const { clientX: x, clientY: y } = e.touches[0];
        if (drag.sideways === null && Math.hypot(x - drag.x, y - drag.y) > 8) drag.sideways = Math.abs(x - drag.x) > Math.abs(y - drag.y);
        if (drag.sideways) {
          scroller.scrollLeft -= x - drag.x;
          drag.x = x;
        }
        return;
      }
      if (e.touches.length !== 2 || !lastDist || penActive()) return;
      const d = dist(e.touches);
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      step(d / lastDist, cx, cy, 250);
      lastDist = d;
    };
    const onTouchEnd = (e: TouchEvent) => {
      drag = null;
      if (e.touches.length < 2) lastDist = 0;
    };

    scroller.addEventListener("wheel", onWheel, { passive: false });
    const trackpad = !("ontouchstart" in window);
    if (trackpad) {
      scroller.addEventListener("gesturestart", onGestureStart as EventListener, { passive: false } as AddEventListenerOptions);
      scroller.addEventListener("gesturechange", onGestureChange as EventListener, { passive: false } as AddEventListenerOptions);
    }
    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: true });
    scroller.addEventListener("touchend", onTouchEnd);
    scroller.addEventListener("touchcancel", onTouchEnd);
    return () => {
      if (timer) clearTimeout(timer);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("gesturestart", onGestureStart as EventListener);
      scroller.removeEventListener("gesturechange", onGestureChange as EventListener);
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [scrollRef, contentRef, enabled]);
}
