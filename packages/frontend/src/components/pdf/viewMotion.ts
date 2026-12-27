// Whether the view is moving (a scroll, a wheel, a finger), and whether it is moving fast, for a document's text layers,
// pictures and previews: the main thread belongs to the movement until it has been still for QUIET_MS. One rule, so what
// waits for the stop waits alike. A slow scroll (someone reading) is moving but not fast: the sharp pictures go on being drawn.

import { onDocument } from "../../lib/globalEvents";

const QUIET_MS = 150;
const MOVE_EVENTS = ["scroll", "wheel", "touchmove"] as const;
/** From this many view heights (or widths, sideways) a second a scroll is fast. */
const FAST_SCREENS_PER_SECOND = 1;
/** A speed is measured over the scroll events of the last SPEED_WINDOW_MS, once they span SPEED_MIN_MS. */
const SPEED_WINDOW_MS = 200;
const SPEED_MIN_MS = 100;

export interface ViewMotion {
  moving(): boolean;
  /** Moving, and not measured to be slow. */
  fast(): boolean;
  /** `listener` is told when `moving` or `fast` changes. */
  subscribe(listener: () => void): void;
  stop(): void;
}

/** Watches until `stop`. `assumeMoving` for a watch begun in what may be the middle of a scroll: still is not believed until
 *  QUIET_MS has passed. */
export function watchViewMotion({ assumeMoving = false } = {}): ViewMotion {
  let moving = false;
  let slow = false;
  let still: ReturnType<typeof setTimeout> | undefined;
  let scrolled: Element | null = null;
  let height = 0;
  /** Where the scrolled element was at each recent scroll event. */
  let samples: { at: number; top: number; left: number }[] = [];
  let width = 0;
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  const settle = () => {
    moving = true;
    clearTimeout(still);
    still = setTimeout(() => { moving = false; slow = false; samples = []; tell(); }, QUIET_MS);
  };
  const measure = (event: Event) => {
    const element = event.target as Element;
    const top = element.scrollTop;
    if (top === undefined) return; // the document itself: unmeasured, so fast
    if (element !== scrolled) { scrolled = element; height = element.clientHeight; width = element.clientWidth; samples = []; }
    const at = event.timeStamp;
    samples.push({ at, top, left: element.scrollLeft });
    while (samples[0]!.at < at - SPEED_WINDOW_MS) samples.shift();
    const span = at - samples[0]!.at;
    if (span < SPEED_MIN_MS || height <= 0) return;
    let screens = 0;
    for (let i = 1; i < samples.length; i++) {
      screens += Math.abs(samples[i]!.top - samples[i - 1]!.top) / height;
      screens += Math.abs(samples[i]!.left - samples[i - 1]!.left) / Math.max(1, width);
    }
    slow = screens * (1000 / span) < FAST_SCREENS_PER_SECOND;
  };
  const moved = (event: Event) => {
    const wasMoving = moving, wasSlow = slow;
    settle();
    if (event.type === "scroll") measure(event);
    else if (((event as TouchEvent).touches?.length ?? 0) > 1) { slow = false; samples = []; } // a pinch begins
    if (!wasMoving || wasSlow !== slow) tell();
  };
  const stops = MOVE_EVENTS.map((type) => onDocument(type, moved, { capture: true, passive: true }));
  if (assumeMoving) settle();
  return {
    moving: () => moving,
    fast: () => moving && !slow,
    subscribe: (listener) => { listeners.add(listener); },
    stop: () => { for (const stop of stops) stop(); clearTimeout(still); listeners.clear(); moving = false; slow = false; },
  };
}
