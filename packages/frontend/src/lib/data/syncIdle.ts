// Give the first paint and interactive reads a turn before heavier sync work.
export function onIdle(fn: () => void): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === "function") ric(fn, { timeout: 3000 });
  else setTimeout(fn, 1200);
}
