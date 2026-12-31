// The notes a person took off their own note tree (「從樹上隱藏」), kept for the account (pref "hiddenFromTree") so it
// follows them to every device. It changes no note: whether the tree lists a note is answered by lib/featureNotes
// (`listedInTreeOf`), and search, links, permissions, publishing and other people's trees never ask. Only the note that
// was chosen is kept; what is under it goes and comes back with it. A mark for a note this device does not hold (deleted,
// access taken away, not synced yet) shows nowhere. One dated entry per note (lib/datedMarks): two devices hiding
// different notes both keep theirs when they save through one server; putting a note back stays as a mark for a month.

import { useMemo } from "react";
import { isUuid } from "@onden/markdown";
import { HIDDEN_FROM_TREE_MAX } from "@onden/markdown/contract";
import { createAccountPref } from "./accountPrefStore";
import type { ContentNode } from "./api";
import { isShownNote } from "./nodeTags";
import type { Space } from "./spaces";
import { PREFS } from "./prefs";
import { createDatedMarks, type DatedMarks } from "./datedMarks";

type Entry = { hidden: boolean; at: number };
type Hidden = DatedMarks<Entry>;

const marks = createDatedMarks<Entry>({
  isKey: isUuid,
  max: HIDDEN_FROM_TREE_MAX,
  read: ({ hidden }, at) => (typeof hidden === "boolean" ? { hidden, at } : null),
  forgotten: (entry) => !entry.hidden,
  tie: (entry) => String(entry.hidden),
});

const hiddenFromTreePref = createAccountPref<Hidden>({
  serverKey: "hiddenFromTree",
  follows: "account", // which notes a person wants to see, not how one screen is laid out
  copy: PREFS.hiddenFromTreeCopy,
  parse: marks.parse,
  merge: marks.merge,
});

const idsOf = (all: Hidden | null): ReadonlySet<string> =>
  new Set(Object.entries(all ?? {}).filter(([, entry]) => entry.hidden).map(([id]) => id));

/** The hidden note ids, for code outside a component. */
export const hiddenNoteIds = (): ReadonlySet<string> => idsOf(hiddenFromTreePref.store.get().value);

/** The hidden note ids, re-read when they change; kept in sync like every account preference. */
export function useHiddenNoteIds(): ReadonlySet<string> {
  const { value } = hiddenFromTreePref.useValue();
  return useMemo(() => idsOf(value), [value]);
}

/** Hide the note from the tree, or put it back. Takes effect at once, offline too. */
export function setHiddenFromTree(noteId: string, hidden: boolean): void {
  hiddenFromTreePref.store.save(marks.put(hiddenFromTreePref.store.get().value, noteId, { hidden }));
}

/** The space whose page lists a note that was hidden: its own, and the person's for a note no server has answered. */
export const hiddenSpaceOf = (note: Pick<ContentNode, "space_id">, spaces: readonly Space[]): string | undefined =>
  note.space_id ?? spaces.find((space) => space.kind === "personal")?.id;

/** The chosen notes that are on this device, by the space whose page lists them: what says a space has an
 *  「隱藏的筆記」 list to open. A mark for a note that is gone (deleted, access taken away) counts nowhere. */
export function hiddenNotesBySpace(nodes: readonly ContentNode[], hidden: ReadonlySet<string>, spaces: readonly Space[]): Map<string, ContentNode[]> {
  const bySpace = new Map<string, ContentNode[]>();
  for (const note of nodes) {
    const space = hidden.has(note.id) && isShownNote(note) ? hiddenSpaceOf(note, spaces) : undefined;
    if (space) bySpace.set(space, [...(bySpace.get(space) ?? []), note]);
  }
  return bySpace;
}
