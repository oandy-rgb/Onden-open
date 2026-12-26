// The tree of notes in spaces, as the simulator keeps it, and the relations BETWEEN units of a row (or between rows) that the merge core does not know about.
// Shared by the random run (mergeCrossFieldSim.test.ts) and the exhaustive one (stampedExhaustive.test.ts, the tree half), so both judge the same local
// changes by the same relations. The table of relations and the proposal: docs/architecture/proposals/merge-cross-field-invariants-2026-11-19.md; the
// properties they stand for: docs/architecture/proposals/sync-exchange-properties-2026-12-01.md §2d. Pure memory; no database.
//
// The notes here have the units the database has for this (content_nodes.parent, .space, .sort, the trash) and spaces have .deleted; every local change is made
// the way the product's write paths make it, each checked against what that node holds when it writes (the product refuses the rest):
//   new      under a live note (taking its space, content_nodes_derive_space) or at the top of a live space
//   reparent within the note's own space, never under itself or its descendants (services/nodeTree.ts assertReparent), parent + sort in ONE write (migration 209);
//            a detach to the top also stamps the space the note is in (migration 218 sync_stamp_space_with_root)
//   to space the note detached at the top of another live space: ONE write of its parent (also when it was at the top) and of the space written for it (services/spaces.ts moveToSpace;
//            since migration 218 the notes under it are not written: they are in its space because of where they are)
//   trash    the note and its live subtree (services/nodeTrash.ts trashLive)
//   restore  the note, the trashed notes above it, and the notes trashed together with it (the same write), in ONE write (services/nodeTrash.ts restoreLive;
//            "together" is read from the stamp of the trash write, as deletedTogether does without an explicit trash_groups group, which the simulator has not)
//   delete space   only a space that holds no note at all (services/spaces.ts deleteSpace)
// A note's space is DERIVED, as the database derives it (rules/space.ts, the function the merge uses: the written space of the top ancestor, after the 4.10 cut).
import { StampedWorld, type SimNode } from "./world.js";
import { NOTE, createdOf, noticeSeenOf } from "./domain.js";
import { createHash } from "node:crypto";
import { type Store, createRow, effectiveUnit, rowKeys, rowOf, storeText, writeField } from "../../../spine/stampedMerge/store.js";
import { type Json, type Stamp, type Unit, stampKey } from "../../../spine/stampedMerge/unit.js";
import { resolveMoveCycles, type ParentLink } from "../../../spine/stampedMerge/rules/moveCycle.js";
import { trashOrphanedChildren, type Deletion, type TreeNote } from "../../../spine/stampedMerge/rules/trash.js";
import { cutParents, spacesOfTree, type ShownParents, type SpaceTreeRow } from "../../../spine/stampedMerge/rules/space.js";

export const SPACE = "space";
export type Relation = "R1 parent × space" | "R2 note in a deleted space" | "R3 a loop after the 4.10 view" | "R4 live note under a trashed one after the 4.9 view";

// ── what a store holds ──────────────────────────────────────────────────────────────────────────────────
const winner = (s: Store, table: string, row: string, field: string): Json | undefined => {
  const u = effectiveUnit(s, { table, row, field });
  return u && !u[0]!.deleted ? u[0]!.value : undefined;
};
export const treeNotes = (s: Store) => rowKeys(s, NOTE).map((r) => r.row).filter((id) => rowOf(s, NOTE, id).exists);
export const treeSpaces = (s: Store) => rowKeys(s, SPACE).map((r) => r.row).filter((id) => rowOf(s, SPACE, id).exists);
export const parentOf = (s: Store, id: string) => (winner(s, NOTE, id, "parent") ?? null) as string | null;
/** The winning parent write of a note, as rules/moveCycle.ts takes it. */
export const linkOf = (s: Store, id: string): ParentLink => {
  const win = effectiveUnit(s, { table: NOTE, row: id, field: "parent" })![0]!;
  const from = (win.meta as { from?: string | null } | undefined)?.from;
  return { note: id, parent: (win.value ?? null) as string | null, ...(from === undefined ? {} : { from }), stamp: win.stamp };
};
/** The parents after the 4.10 cut (rules/space.ts cutParents; the store holds every note: nothing is missing). */
export const cutTree = (s: Store): ShownParents => cutParents(spaceRows(s), (id) => linkOf(s, id)).parents;
const spaceRows = (s: Store) => new Map<string, SpaceTreeRow>(treeNotes(s).map((id) => [id, { parent: parentOf(s, id), written: (winner(s, NOTE, id, "space") ?? null) as string | null, tag: false }]));
/** The space each note is in: derived from the tree, as the database does after a merge (rules/space.ts). */
export const noteSpaces = (s: Store): Map<string, string | null> => { const rows = spaceRows(s); return spacesOfTree(rows, cutParents(rows, (id) => linkOf(s, id)).parents, null); };
const spaceOf = (s: Store, id: string) => noteSpaces(s).get(id) ?? null;
/** The trash unit's winning write is a deletion (written by a person; the 4.9 view's notes are not). */
export const isTrashed = (s: Store, id: string) => !!effectiveUnit(s, { table: NOTE, row: id, field: "trashed" })?.[0]?.deleted;
/** A deletion a person wrote for the space. */
export const deletionWritten = (s: Store, id: string) => winner(s, SPACE, id, "deleted") === true;
/** The space is shown deleted: its deletion is written and no note is in it, live or in the trash (migrations 218 and 247 spaces_show_deleted: a note there came by
 *  a write the deleter had not seen, so the space is kept and the deletion stays written until the space is empty; a note in the trash of a space shown deleted could
 *  not be reached). The local writes below see the space as this view shows it. */
export const spaceDeleted = (s: Store, id: string, inSpace: ReadonlyMap<string, string | null> = noteSpaces(s)) =>
  deletionWritten(s, id) && !treeNotes(s).some((n) => inSpace.get(n) === id);
/** `id` and every note whose parent chain reaches it, as this store has them. */
function subtree(s: Store, id: string): string[] {
  const all = treeNotes(s), out = [id];
  for (let grew = true; grew;) { grew = false; for (const n of all) if (!out.includes(n) && out.includes(parentOf(s, n) ?? "")) { out.push(n); grew = true; } }
  return out;
}
const trashStamp = (s: Store, id: string): string | null => { const c = effectiveUnit(s, { table: NOTE, row: id, field: "trashed" })?.[0]; return c?.deleted ? stampKey(c.stamp) : null; };
const at = <T,>(xs: readonly T[], f: number): T => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))]!;

// ── local changes ───────────────────────────────────────────────────────────────────────────────────────
/** One local change with every choice made (the exhaustive run lists them all; the random run picks one by its numbers). */
export type TreeOp =
  | { kind: "new"; parent: string | null; space: string }
  | { kind: "reparent"; note: string; to: string | null }
  | { kind: "toSpace"; note: string; to: string }
  | { kind: "trash"; note: string }
  | { kind: "restore"; note: string }
  | { kind: "deleteSpace"; space: string };
export type TreeKind = TreeOp["kind"];

let uniq = 0;
export const resetTreeIds = (): void => { uniq = 0; };

/** What restoreLive brings back with `id`: the trashed notes above it (top first), the note, and the notes trashed with it by the same write unless it was itself taken along. */
function restored(s: Store, id: string): string[] {
  const above: string[] = [], seen = new Set([id]);
  for (let p = parentOf(s, id); p !== null && !seen.has(p) && rowOf(s, NOTE, p).exists; p = parentOf(s, p)) { seen.add(p); if (isTrashed(s, p)) above.unshift(p); }
  const stamp = trashStamp(s, id), parent = parentOf(s, id);
  const takenAlong = parent !== null && trashStamp(s, parent) === stamp;
  const together = takenAlong ? [] : subtree(s, id).filter((m) => m !== id && trashStamp(s, m) === stamp);
  // a loop of merged parents can make a note both an ancestor and one trashed together: it comes back once (one write per unit and stamp; a
  // second writeField under the same stamp would say it had seen itself, which the merge refuses as malformed; the database keeps the first saw instead)
  return [...new Set([...above, id, ...together])];
}

/** Every local change this store allows, of the kinds asked for (the product's checks above, against what this node holds). */
export function treeOps(s: Store, kinds: readonly TreeKind[]): TreeOp[] {
  const all = treeNotes(s), liveNotes = all.filter((id) => !isTrashed(s, id)), liveSpaces = treeSpaces(s).filter((id) => !spaceDeleted(s, id));
  const inSpace = noteSpaces(s), out: TreeOp[] = [];
  for (const kind of kinds) {
    if (kind === "reparent") for (const note of liveNotes) {
      const below = subtree(s, note), from = parentOf(s, note);
      for (const to of [null, ...liveNotes.filter((x) => inSpace.get(x) === inSpace.get(note) && !below.includes(x))]) if (to !== from) out.push({ kind, note, to });
    }
    if (kind === "toSpace") for (const note of liveNotes) for (const to of liveSpaces) if (to !== inSpace.get(note)) out.push({ kind, note, to });
    if (kind === "trash") for (const note of liveNotes) out.push({ kind, note });
    if (kind === "restore") for (const note of all) if (isTrashed(s, note)) out.push({ kind, note });
    if (kind === "new") { for (const parent of liveNotes) out.push({ kind, parent, space: inSpace.get(parent)! }); for (const space of liveSpaces) out.push({ kind, parent: null, space }); }
    if (kind === "deleteSpace" && liveSpaces.length >= 2) for (const space of liveSpaces) if (!all.some((id) => inSpace.get(id) === space)) out.push({ kind, space });
  }
  return out;
}

/** The change the random run makes for `kind` and its three numbers in 0..1, or nothing when this store allows none. */
export function randomTreeOp(s: Store, kind: Exclude<TreeKind, "restore">, [p, q, r]: [number, number, number]): TreeOp | undefined {
  const liveNotes = treeNotes(s).filter((id) => !isTrashed(s, id));
  const liveSpaces = treeSpaces(s).filter((id) => !spaceDeleted(s, id));
  switch (kind) {
    case "new": {
      const parent = liveNotes.length && q < 0.6 ? at(liveNotes, p) : null;
      const space = parent ? spaceOf(s, parent) : liveSpaces.length ? at(liveSpaces, r) : null;
      return space ? { kind, parent, space } : undefined;
    }
    case "reparent": {
      if (liveNotes.length < 2) return undefined;
      const note = at(liveNotes, p), sp0 = spaceOf(s, note);
      const to = r < 0.2 ? null : at(liveNotes.filter((x) => spaceOf(s, x) === sp0 && !subtree(s, note).includes(x)), q) ?? null;
      return to === parentOf(s, note) ? undefined : { kind, note, to };
    }
    case "toSpace": {
      if (!liveNotes.length) return undefined;
      const note = at(liveNotes, p), targets = liveSpaces.filter((x) => x !== spaceOf(s, note));
      return targets.length ? { kind, note, to: at(targets, q) } : undefined;
    }
    case "trash": return liveNotes.length ? { kind, note: at(liveNotes, p) } : undefined;
    case "deleteSpace": {
      const inSpace = noteSpaces(s);
      const empty = liveSpaces.filter((x) => !treeNotes(s).some((id) => inSpace.get(id) === x));
      return liveSpaces.length < 2 || !empty.length ? undefined : { kind, space: at(empty, p) };
    }
  }
}

/** Make the change on node `n`, as the product's write path writes it (file header). */
export function applyTreeOp(w: StampedWorld, n: SimNode, op: TreeOp): void {
  const s = n.store;
  const L = (change: (st: Store, sp: Stamp) => Store) => w.local(n, op.kind, change);
  switch (op.kind) {
    case "new": {
      const id = `n${++uniq}`;
      L((st, sp) => createRow(st, { table: NOTE, row: id }, sp, { parent: op.parent, space: op.space, sort: `k${uniq}` }));
      return;
    }
    case "reparent": {
      const { note: id, to } = op, sp0 = spaceOf(s, id), from = parentOf(s, id);
      L((st, sp) => {
        const placed = writeField(writeField(st, { table: NOTE, row: id, field: "parent" }, sp, { value: to, meta: { from } }), { table: NOTE, row: id, field: "sort" }, sp, { value: `k${++uniq}` });
        // a note that comes to the top writes the space it is in, with the same write (migration 218)
        return to === null ? writeField(placed, { table: NOTE, row: id, field: "space" }, sp, { value: sp0 }) : placed;
      });
      return;
    }
    case "toSpace": {
      const { note: id, to } = op, from = parentOf(s, id);
      // its parent is written too, also when it was already at the top (migration 218 sync_stamp_parent_with_space: a top note's space and parent are one place)
      L((st, sp) => writeField(writeField(st, { table: NOTE, row: id, field: "parent" }, sp, { value: null, meta: { from } }), { table: NOTE, row: id, field: "space" }, sp, { value: to }));
      return;
    }
    case "trash": {
      const taking = subtree(s, op.note).filter((x) => !isTrashed(s, x));
      L((st, sp) => { let out = st; for (const m of taking) out = writeField(out, { table: NOTE, row: m, field: "trashed" }, sp, { deleted: true, meta: { seen: noticeSeenOf(st, NOTE, m) } }); return out; });
      return;
    }
    case "restore": {
      const bringing = restored(s, op.note);
      L((st, sp) => bringing.reduce((out, m) => writeField(out, { table: NOTE, row: m, field: "trashed" }, sp, { value: false }), st));
      return;
    }
    case "deleteSpace":
      L((st, sp) => writeField(st, { table: SPACE, row: op.space, field: "deleted" }, sp, { value: true }));
      return;
  }
}

/** Spaces every node holds from the start (made on n0; the caller delivers the message). */
export const seedSpaces = (w: StampedWorld, ids: readonly string[]): void =>
  w.local(w.nodes[0]!, "spaces", (st, sp) => ids.reduce((acc, id) => createRow(acc, { table: SPACE, row: id }, sp, { deleted: false }), st));

// ── the relations ───────────────────────────────────────────────────────────────────────────────────────
const deletionOf = (u: Unit | undefined): Deletion | null => {
  const c = u?.[0];
  return c?.deleted ? { stamp: c.stamp, seen: ((c.meta as { seen?: Record<string, number> } | undefined)?.seen) ?? {} } : null;
};
function hasLoop(parents: ReadonlyMap<string, string | null>): boolean {
  for (const start of parents.keys()) {
    const seen = new Set<string>();
    for (let x: string | null | undefined = start; x; x = parents.get(x)) { if (seen.has(x)) return true; seen.add(x); }
  }
  return false;
}
/** The notes as the 4.9 view reads them (where they are is the shown tree, `cutTree`). */
export const treeForTrash = (s: Store): TreeNote[] => treeNotes(s).map((id) => ({ id, created: createdOf(s, NOTE, id), placed: linkOf(s, id).stamp, deleted: deletionOf(effectiveUnit(s, { table: NOTE, row: id, field: "trashed" })) }));
/** What the 4.9 view puts in the trash, on the shown tree (rules/trash.ts, the parents after the 4.10 cut: the same tree a note's space follows). */
export const trashView = (s: Store) => trashOrphanedChildren(treeForTrash(s), cutTree(s), new Map());
/** The notes shown in the trash: written there, or put there by the 4.9 view. */
export const shownTrashed = (s: Store): Set<string> => {
  const fixed = new Set(trashView(s).fixes.map((f) => f.note));
  return new Set(treeNotes(s).filter((id) => isTrashed(s, id) || fixed.has(id)));
};
/** Every relation broken in `s`, each as "<relation>: <what>". */
export function brokenRelations(s: Store): { relation: Relation; what: string }[] {
  const out: { relation: Relation; what: string }[] = [];
  const all = treeNotes(s), inSpace = noteSpaces(s);
  for (const id of all) {
    const p = parentOf(s, id);
    if (p !== null && all.includes(p) && inSpace.get(p) !== inSpace.get(id)) out.push({ relation: "R1 parent × space", what: `${id} in ${inSpace.get(id)} under ${p} in ${inSpace.get(p)}` });
    const sp = inSpace.get(id) ?? null;
    if (sp && spaceDeleted(s, sp, inSpace)) out.push({ relation: "R2 note in a deleted space", what: `${id} in ${sp}${isTrashed(s, id) ? " (in the trash)" : ""}` });
  }
  if (hasLoop(resolveMoveCycles(all.map((id) => linkOf(s, id))).parents)) out.push({ relation: "R3 a loop after the 4.10 view", what: "" });
  for (const what of trashAcrossCut(s)) out.push({ relation: "R4 live note under a trashed one after the 4.9 view", what });
  return out;
}

/**
 * R4 in the tree every node shows (XT4 and XT4b, docs/architecture/proposals/sync-exchange-properties-2026-12-01.md §2d): a note that is shown live although
 * a note above it in the shown tree (the parents after the 4.10 cut) was put in the trash by a person, each as "<note> under <that note>". Judged by walking
 * the shown tree here, not by asking rules/trash.ts again, so a view that walks another tree is caught (`trashed`: what such a view shows in the trash; the
 * exhaustive run's control hands it a view over the merged parents).
 */
export function trashAcrossCut(s: Store, trashed: ReadonlySet<string> = shownTrashed(s)): string[] {
  const parents = cutTree(s), out: string[] = [];
  for (const id of treeNotes(s)) {
    if (trashed.has(id)) continue;
    const seen = new Set([id]);
    for (let p = parents.get(id) ?? null; p !== null && !seen.has(p); p = parents.get(p) ?? null) {
      seen.add(p);
      if (isTrashed(s, p)) { out.push(`${id} under ${p}`); break; }
    }
  }
  return out;
}

/** What every node shows of the tree: the parents after the 4.10 cut, each note's space, and the notes in the trash (after the 4.9 view). A function of the store. */
export const shownTree = (s: Store): string => {
  const parents = cutTree(s), spaces = noteSpaces(s), trashed = shownTrashed(s);
  return treeNotes(s).sort().map((id) => `${id}<${parents.get(id) ?? "-"}@${spaces.get(id) ?? "-"}${trashed.has(id) ? " trashed" : ""}`).join(" ");
};

/** Everything this file judges a store by, computed once per store: the relations (R4 is XT4b), the shown tree, and whether the 4.10 cut and the 4.9 view changed anything. */
export type TreeView = { broken: ReturnType<typeof brokenRelations>; shown: string; loopCut: boolean; orphans: number };
/** A function of the store: the exhaustive run meets the same stores again and again (bounded: it is a cache, not a record). */
const viewCache = new Map<string, TreeView>();
export function treeView(s: Store): TreeView {
  const key = createHash("sha256").update(storeText(s)).digest("base64");
  let hit = viewCache.get(key);
  if (!hit) {
    if (viewCache.size >= 200_000) viewCache.clear();
    const cut = cutTree(s);
    hit = { broken: brokenRelations(s), shown: shownTree(s), loopCut: treeNotes(s).some((id) => (cut.get(id) ?? null) !== linkOf(s, id).parent), orphans: trashView(s).fixes.length };
    viewCache.set(key, hit);
  }
  return hit;
}

/** The world, with every merge step (a delivered message, a gossip, the final retransmission) followed by a check of the relations on the node that merged. */
export class CheckedWorld extends StampedWorld {
  readonly broken: { step: number; node: string; relation: Relation; what: string }[] = [];
  step = 0;
  override ingest(n: SimNode, items: Parameters<StampedWorld["ingest"]>[1]): void {
    super.ingest(n, items);
    for (const b of treeView(n.store).broken) this.broken.push({ step: this.step, node: n.id, ...b });
  }
}
