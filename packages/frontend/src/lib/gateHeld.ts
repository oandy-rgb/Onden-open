import { paneNoteOf } from "./documentAccess";

/** Input held while the membership gate was up (typing: components/GateTypingBuffer, pen: lib/gateStrokes) goes
 *  back only where it was meant: the element is still there and its pane shows the note it showed. A refused check
 *  never gets this far: both holders are unmounted, and what they hold goes with them. */
export function stillWhereMeant(el: Element | null, note: string | null): boolean {
  return !!el?.isConnected && paneNoteOf(el) === note;
}
