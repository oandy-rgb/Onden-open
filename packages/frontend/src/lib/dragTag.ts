// What the card beside a carried task says and where it is (ui DragTag draws it; lib/taskDrag sets it). Its own
// small file: the ui folder is on the first screen, the drag code is not.

import { registerModuleState } from "./moduleState";

type DragTagState = { text: string; x: number; y: number };

let tag: DragTagState | null = null;
const listeners = new Set<() => void>();

/** Shows, moves or (null) hides the card. */
export function setDragTag(next: DragTagState | null): void {
  if (tag === next || (tag && next && tag.text === next.text && tag.x === next.x && tag.y === next.y)) return;
  tag = next;
  for (const fn of listeners) fn();
}
export const currentDragTag = (): DragTagState | null => tag;
export const subscribeDragTag = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

registerModuleState({ name: "dragTag", scope: "ui", clear: () => setDragTag(null) });
