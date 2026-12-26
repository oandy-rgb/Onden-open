// The note a typed name points at (quick capture's `[[name`, quick-add's `@name`):
// the one whose title is the name, compared as a [[link]] compares it, among the
// notes the caller says may hold what is being written. A merely similar title is
// never an answer: writing into the wrong note is worse than saying none was found.
// It reads the loaded notes, not the search: a search reads `:`, `#` or `-` in a
// title as a filter and answers only so many rows.

import type { ContentNode } from "./api";
import { listsAsNote } from "./nodeTags";
import { resolveNoteByTitle } from "./wikilinkTargets";

export function noteNamed(name: string, nodes: readonly ContentNode[], canHold: (noteId: string) => boolean): ContentNode | null {
  return resolveNoteByTitle(name, nodes.filter((node) => listsAsNote(node) && canHold(node.id)), undefined);
}
