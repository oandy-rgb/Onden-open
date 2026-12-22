// A note's pin, colour and place as operations the sidebar menu, the ⌘K palette,
// the note's own menus and the place line share, so none of them composes the
// attribute writes itself. All ride the reserved attributes of lib/noteMarks.
// The same writer stores the per-note dismissal of NoteSplitHint.

import { PLACE_ATTR } from "@onden/markdown/contract";
import type { ContentNode } from "../api";
import { SPLIT_HINT_OFF_ATTR } from "@onden/markdown/contract";
import { COLOR_ATTR, PINNED_ATTR, isPinned } from "../noteMarks";
import { runBackgroundWrite } from "./backgroundWrite";
import { propertyWriter } from "./domainWriters";

export const noteMarkActions = {
  /** Pin the note, or unpin it when it is pinned. */
  togglePin(node: Pick<ContentNode, "id" | "attrs">): void {
    runBackgroundWrite(isPinned(node)
      ? propertyWriter.remove(node.id, PINNED_ATTR)
      : propertyWriter.set(node.id, PINNED_ATTR, "true", { value_type: "bool", is_inheritable: false }));
  },
  /** Colour the note (#rrggbb); null clears it. */
  setColor(nodeId: string, color: string | null): void {
    runBackgroundWrite(color === null
      ? propertyWriter.remove(nodeId, COLOR_ATTR)
      : propertyWriter.set(nodeId, COLOR_ATTR, color, { value_type: "text", is_inheritable: false }));
  },
  /** Give the note a place (its stored value, `encodePlace` of @onden/markdown/place), or take it away (null). Awaited
   *  by the place dialog, which closes only once the write is confirmed (by the server, or kept by the queue) and keeps
   *  what was pasted when it is refused (already reported). The value is encoded by the caller, so the place rules stay
   *  out of the boot JS that this file is part of. */
  setPlace(nodeId: string, value: string | null) {
    return value === null
      ? propertyWriter.remove(nodeId, PLACE_ATTR)
      : propertyWriter.set(nodeId, PLACE_ATTR, value, { value_type: "text", is_inheritable: false });
  },
  /** Stop offering 「拆成幾則」 for this note, on every device (the mark rides with the note, not this device). */
  hideSplitHint(nodeId: string): void {
    runBackgroundWrite(propertyWriter.set(nodeId, SPLIT_HINT_OFF_ATTR, "true", { value_type: "bool", is_inheritable: false }));
  },
};
