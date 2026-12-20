"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";

/** The functions given last, behind ones that never change. */
export function useLatest<T extends object>(functions: T): T {
  const ref = useRef(functions);
  useLayoutEffect(() => {
    ref.current = functions;
  });
  const call = useCallback((name: keyof T, args: unknown[]) => (ref.current[name] as (...a: unknown[]) => unknown)(...args), []);
  const names = Object.keys(functions).join();
  return useMemo(() => Object.fromEntries(names.split(",").map((name) => [name, (...args: unknown[]) => call(name as keyof T, args)])) as T, [names, call]);
}
