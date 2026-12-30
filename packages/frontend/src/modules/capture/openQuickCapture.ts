// Opening quick capture goes through a window event, so the phone's ＋, ⌘⇧N and the
// palette only call openQuickCapture(). Kept apart from the box so callers do not
// pull its code in (QuickCaptureHost loads the box on the first request).

import { emitWindowEvent } from "../../lib/globalEvents";

export const OPEN_QUICK_CAPTURE_EVENT = "onden-open-quick-capture";

/** `intoSpace`: a space's own page asked, so the words wait in that space's inbox unless a place is picked. */
export type OpenQuickCapture = { intoSpace?: string };

/** Open the capture box (focused, ready to type). */
export function openQuickCapture(intoSpace?: string): void {
  emitWindowEvent(OPEN_QUICK_CAPTURE_EVENT, typeof intoSpace === "string" ? { intoSpace } : undefined);
}
