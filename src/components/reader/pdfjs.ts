"use client";

import { isWebKit } from "./browserCompat";

type PdfJs = typeof import("pdfjs-dist");
let loading: Promise<PdfJs> | null = null;

/**
 * pdf.js. Its normal build needs very recent browser features; Safari gets the build made for older browsers,
 * because an iPad's Safari is only as new as its iPadOS. Pages are drawn in a worker, so scrolling and writing
 * don't wait for them (pdf.js draws them on the page itself where the browser can't do that).
 */
export function loadPdfjs(): Promise<PdfJs> {
  loading ??= (async () => {
    const pdfjs = isWebKit ? ((await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs) : await import("pdfjs-dist");
    const from = isWebKit ? "/pdfjs/legacy" : "/pdfjs";
    pdfjs.GlobalWorkerOptions.workerSrc = `${from}/pdf.worker.min.mjs`;
    pdfjs.GlobalWorkerOptions.rendererSrc = `${from}/pdf.renderer.min.mjs`;
    return pdfjs;
  })();
  return loading;
}
