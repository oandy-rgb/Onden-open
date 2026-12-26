// Whether the view is moving (a scroll, a wheel, a finger), for a document's text layers, pictures and previews: the main
// thread belongs to the movement until it has been still for QUIET_MS. One rule, so what waits for the stop waits alike.

import { onDocument } from "../../lib/globalEvents";

const QUIET_MS = 150;
const MOVE_EVENTS = ["scroll", "wheel", "touchmove"] as const;

export interface ViewMotion {
  moving(): boolean;
  /** `listener` is told when the view starts to move and when it has settled. */
  subscribe(listener: () => void): void;
  stop(): void;
}

/** Watches until `stop`. `assumeMoving` for a watch begun in what may be the middle of a scroll: still is not believed until
 *  QUIET_MS has passed. */
export function watchViewMotion({ assumeMoving = false } = {}): ViewMotion {
  let moving = false;
  let still: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  const settle = () => {
    moving = true;
    clearTimeout(still);
    still = setTimeout(() => { moving = false; tell(); }, QUIET_MS);
  };
  const moved = () => {
    const was = moving;
    settle();
    if (!was) tell();
  };
  const stops = MOVE_EVENTS.map((type) => onDocument(type, moved, { capture: true, passive: true }));
  if (assumeMoving) settle();
  return {
    moving: () => moving,
    subscribe: (listener) => { listeners.add(listener); },
    stop: () => { for (const stop of stops) stop(); clearTimeout(still); listeners.clear(); moving = false; },
  };
}
