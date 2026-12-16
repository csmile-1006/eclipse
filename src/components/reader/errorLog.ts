"use client";

/** The last few errors on this page, attached to bug reports (the reporter sees and can remove them). */
const MAX = 15;
const entries: string[] = [];
let installed = false;

function add(text: string) {
  const line = `${new Date().toTimeString().slice(0, 8)} ${text.replace(/\s+/g, " ").trim().slice(0, 300)}`;
  if (entries[entries.length - 1]?.endsWith(line.slice(9))) return; // the same error repeating
  entries.push(line);
  if (entries.length > MAX) entries.shift();
}

export function installErrorLog() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => add(`${e.message}${e.filename ? ` (${e.filename.split("/").pop()}:${e.lineno})` : ""}`));
  window.addEventListener("unhandledrejection", (e) => {
    const r: unknown = e.reason;
    add(`Unhandled: ${r instanceof Error ? r.message : String(r)}`);
  });
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    add(args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
    orig(...args);
  };
}

export const recentErrors = () => [...entries];
