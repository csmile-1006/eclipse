"use client";

/**
 * Over Tailscale Eclipse is opened at a plain http:// address (the connection itself is encrypted). Browsers
 * leave out two things on such pages that Eclipse uses everywhere; import this first to have them.
 */
if (typeof window !== "undefined") {
  if (!crypto.randomUUID) {
    crypto.randomUUID = () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
  }
  if (!navigator.clipboard) {
    const writeText = async (text: string) => {
      const area = document.createElement("textarea");
      area.value = text;
      area.readOnly = true;
      area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
      document.body.append(area);
      area.select();
      area.setSelectionRange(0, text.length);
      const done = document.execCommand("copy");
      area.remove();
      if (!done) throw new Error("복사하지 못했어요.");
    };
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  }
}

/** Canvas pixels per CSS pixel for a page of this size. An iPad shows nothing at all beyond 16.7 million pixels. */
export function canvasScale(width: number, height: number): number {
  const scale = Math.min(window.devicePixelRatio || 1, 2.5);
  return isWebKit ? Math.min(scale, Math.sqrt(16_000_000 / (width * height))) : scale;
}

/** Safari and every browser on iPad and iPhone. */
export const isWebKit = typeof navigator !== "undefined" && /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)|Edg\//.test(navigator.userAgent);
