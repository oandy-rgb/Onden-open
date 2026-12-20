// Which cards on a board are parent and sub-note of each other: the note's own
// place (`parent_id`) plus every shortcut (note_pointers: "this note also sits
// under that parent") whose parent and target both have a card on the board.
// The board draws one parent line per link and "tidy up" (lib/boardTidy) lays the
// links out as layers, so a note under two parents gets one card with two lines in.
//
// A shortcut may sit under its own target's descendant (services/pointers.ts
// allows it: the target itself does not move), which would make the links a
// loop. Such a shortcut is left out, by a rule that does not depend on the order
// the rows arrived in: own places first, then the shortcuts by (parent, target);
// a shortcut is left out when its target already reaches its parent through the
// links kept so far. Every device computes the same set; nothing is written back.

import type { ContentNode, NotePointer } from "@onden/contract";

type BoardLink = {
  /** The board's line id: `parent-<child>` for a note's own place, `pointer-<pointer id>` for a shortcut. */
  id: string;
  parentId: string;
  childId: string;
  via: "parent" | "pointer";
};

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function boardLinks({ cardIds, notes, pointers = [] }: {
  cardIds: Iterable<string>;
  notes: readonly Pick<ContentNode, "id" | "parent_id">[];
  pointers?: readonly Pick<NotePointer, "id" | "parent_id" | "target_id">[];
}): BoardLink[] {
  const onBoard = new Set(cardIds);
  const kids = new Map<string, Set<string>>();
  const link = (parentId: string, childId: string) => {
    const set = kids.get(parentId);
    if (set) set.add(childId); else kids.set(parentId, new Set([childId]));
  };
  const has = (parentId: string, childId: string) => kids.get(parentId)?.has(childId) ?? false;
  /** Whether `from` reaches `to` along the links kept so far. */
  const reaches = (from: string, to: string) => {
    const stack = [from];
    const seen = new Set(stack);
    while (stack.length) {
      const at = stack.pop()!;
      if (at === to) return true;
      for (const next of kids.get(at) ?? []) if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
    return false;
  };

  const out: BoardLink[] = [];
  const own = notes
    .filter((note) => note.parent_id && note.parent_id !== note.id && onBoard.has(note.id) && onBoard.has(note.parent_id))
    .sort((a, b) => byText(a.id, b.id));
  for (const note of own) {
    link(note.parent_id!, note.id);
    out.push({ id: `parent-${note.id}`, parentId: note.parent_id!, childId: note.id, via: "parent" });
  }
  const shortcuts = pointers
    .filter((p) => p.parent_id && p.parent_id !== p.target_id && onBoard.has(p.parent_id) && onBoard.has(p.target_id))
    .sort((a, b) => byText(a.parent_id!, b.parent_id!) || byText(a.target_id, b.target_id) || byText(a.id, b.id));
  for (const p of shortcuts) {
    const parentId = p.parent_id!;
    // One line per place: a shortcut under the note's own parent adds nothing.
    if (has(parentId, p.target_id) || reaches(p.target_id, parentId)) continue;
    link(parentId, p.target_id);
    out.push({ id: `pointer-${p.id}`, parentId, childId: p.target_id, via: "pointer" });
  }
  return out;
}
