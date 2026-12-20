// Where a note is shown: its home (parent_id, the top level when null) and the
// shortcuts that also place it under other notes (note_pointers, services/
// pointers.ts on the server). One reading for the sidebar's 「在 N 處」 mark and
// the info panel's 位置 list (components/NoteLocations.tsx), so both count the
// same places.
//
// Only shortcuts whose parent is a note in `nodes` count: the sidebar draws a
// shortcut only under a parent row it has, and a parent this device does not
// hold (trashed, or one the server never sent) is a place nobody can see here.
//
//   const places = notePlaces(note.id, nodes, pointers);
//   places.home          // the parent note, or null at the top level
//   places.shortcuts     // [{ pointer, parent }] by the parent's title
//   shortcutCounts(pointers, nodes).get(note.id) // how many shortcuts it has

import type { ContentNode, NotePointer } from "@onden/contract";
import { nodeIndexOf } from "./nodeIndex";

type Node = Pick<ContentNode, "id" | "parent_id" | "title">;

/** A shortcut of a note and the note it is placed under. */
export type NoteShortcut<N extends Node = ContentNode> = { pointer: NotePointer; parent: N };

type NotePlaces<N extends Node = ContentNode> = {
  /** The note's own parent (its primary place); null: the top level, or a parent not held here. */
  home: N | null;
  shortcuts: NoteShortcut<N>[];
};

/** The places `noteId` is shown, from the nodes and pointers this device holds. */
export function notePlaces<N extends Node>(noteId: string, nodes: readonly N[], pointers: readonly NotePointer[] | undefined): NotePlaces<N> {
  const byId = nodeIndexOf(nodes);
  const note = byId.get(noteId);
  const home = note?.parent_id ? byId.get(note.parent_id) ?? null : null;
  const shortcuts: NoteShortcut<N>[] = [];
  for (const pointer of pointers ?? []) {
    if (pointer.target_id !== noteId || !pointer.parent_id) continue;
    const parent = byId.get(pointer.parent_id);
    if (parent) shortcuts.push({ pointer, parent });
  }
  // A pointer's order_key orders it among its parent's children, not among the note's other places.
  shortcuts.sort((a, b) => a.parent.title.localeCompare(b.parent.title) || a.pointer.id.localeCompare(b.pointer.id));
  return { home, shortcuts };
}

/** How many shortcuts each note has (the same count notePlaces gives), by note id; notes with none are absent. */
export function shortcutCounts(pointers: readonly NotePointer[] | undefined, nodes: readonly Pick<ContentNode, "id">[]): Map<string, number> {
  const held = new Set(nodes.map((n) => n.id));
  const counts = new Map<string, number>();
  for (const pointer of pointers ?? []) {
    if (!pointer.parent_id || !held.has(pointer.parent_id) || !held.has(pointer.target_id)) continue;
    counts.set(pointer.target_id, (counts.get(pointer.target_id) ?? 0) + 1);
  }
  return counts;
}
