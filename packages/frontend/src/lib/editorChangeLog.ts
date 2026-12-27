// The editor's own edits as one CodeMirror ChangeSet per note, so a save can tell the server
// exactly what changed (PATCH body_change.changes) and block anchors move with the same mapPos the
// editor uses. Best effort: the server applies the set to its copy of the old body and only trusts it
// when the result equals the new body (services/blockAnchors/changes.ts), so a stale or mismatched
// log costs nothing but a derived diff on the server.
//
// The blocks the person moved (lib/editorBlockMove) go along as `moves` (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.3).
// A ChangeSet says a move as a deletion here and typing there, so once a block has moved the log also follows which stretches of the base text stand
// where now: a moved block is sent only while it still stands whole, so one edited before or after the move, or undone, says nothing.

import type { ChangeDesc, ChangeSet } from "@codemirror/state";
import { randomUUID } from "./uuid";

/** Tells this browser profile's edits apart from another device's in anchor history. */
const DEVICE = `web-${randomUUID()}`;

type Carried = { id: string; from: number; to: number };
/** A stretch of an earlier text that stands unchanged in a later one: `len` characters from `was`, now at `now`. */
type Kept = { was: number; now: number; len: number };
/** A block that was moved: where it is in the base text. */
type Moved = { from: number; len: number; kind: "block" | "section"; movedAt: number };
/** `kept`: from the base text to the present one, held only once a block has moved. */
type Blocks = { kept: Kept[]; moves: Moved[] };
type Edits = { composed: ChangeSet; blocks?: Blocks };
type Log = Edits & { carried: Carried[] };
const logs = new Map<string, Log>();

/** One move, as the editor's transaction says it (lib/editorBlockMove): the block at `from`..`to` of the text before now starts at `at`. */
export type BlockMove = { from: number; to: number; at: number; kind: "block" | "section" };

/** What a ChangeSet leaves standing. */
function keptBy(changes: ChangeDesc): Kept[] {
  const kept: Kept[] = [];
  changes.iterGaps((was, now, len) => { kept.push({ was, now, len }); });
  return kept;
}

/** `first`, then `then`: what stands through both, neighbours that continue each other on both sides joined into one. */
function through(first: readonly Kept[], then: readonly Kept[]): Kept[] {
  const out: Kept[] = [];
  for (const b of [...then].sort((x, y) => x.now - y.now)) {
    for (const a of first) {
      const start = Math.max(a.now, b.was), end = Math.min(a.now + a.len, b.was + b.len);
      if (start < end) out.push({ was: a.was + start - a.now, now: b.now + start - b.was, len: end - start });
    }
  }
  out.sort((x, y) => x.now - y.now);
  return out.reduce<Kept[]>((joined, k) => {
    const last = joined.at(-1);
    if (last && last.was + last.len === k.was && last.now + last.len === k.now) last.len += k.len;
    else joined.push({ ...k });
    return joined;
  }, []);
}

/** Where `len` characters at `from` of the earlier text are now, or null when they do not stand whole. */
function nowAt(kept: readonly Kept[], from: number, len: number): number | null {
  const k = kept.find((x) => x.was <= from && from + len <= x.was + x.len);
  return k ? k.now + from - k.was : null;
}

/** `later` over `earlier`: one record per block, the last move's. */
function movesOver(earlier: readonly Moved[], later: readonly Moved[]): Moved[] {
  return [...earlier.filter((m) => !later.some((n) => n.from === m.from && n.len === m.len)), ...later];
}

/** The blocks of `log` after `changes`, which moved `move` when the person moved a block. */
function blocksAfter(log: Log | undefined, changes: ChangeSet, move: BlockMove | undefined): Blocks | undefined {
  if (!log?.blocks && !move) return undefined;
  const before = log?.blocks?.kept ?? (log ? keptBy(log.composed) : [{ was: 0, now: 0, len: changes.length }]);
  let moves = log?.blocks?.moves ?? [];
  let step = keptBy(changes);
  if (move) {
    const len = move.to - move.from;
    // the moved block is deleted and typed again by the change; it is the same block
    step = [...step, { was: move.from, now: move.at, len }];
    const found = before.find((k) => k.now <= move.from && move.to <= k.now + k.len);
    if (found) moves = movesOver(moves, [{ from: found.was + move.from - found.now, len, kind: move.kind, movedAt: Date.now() }]);
  }
  return { kept: through(before, step), moves };
}

/** A user edit of the editor showing `noteId` (recordEditorUpdate decides what is one). `carried`: paragraphs whose anchors a cut and paste moved
 *  to a new place in this change (lib/editorAnchors carriedInUpdate), at their places after it. */
function recordEditorChange(noteId: string, changes: ChangeSet, carried: readonly Carried[] = [], move?: BlockMove): void {
  let log = logs.get(noteId);
  // A log that does not end where this change begins (a text swapped under the editor without a reset) can no
  // longer describe the edits: compose would throw. Start over from this change.
  if (log && log.composed.newLength !== changes.length) log = undefined;
  const moved = (log?.carried ?? [])
    .map((c) => ({ id: c.id, from: changes.mapPos(c.from, -1), to: changes.mapPos(c.to, 1) }))
    .filter((c) => c.from < c.to);
  logs.set(noteId, { composed: log ? log.composed.compose(changes) : changes, blocks: blocksAfter(log, changes, move), carried: [...moved.filter((c) => !carried.some((n) => n.id === c.id)), ...carried] });
}

/** One document change of the editor showing `noteId`. `external`: the text was replaced from outside (another note
 *  opened, a remote edit, a restore). That is not the person's edit and the text it started from is gone, so what was
 *  logged no longer fits: the log starts over rather than recording it. */
export function recordEditorUpdate(noteId: string, changes: ChangeSet, opts: { external: boolean; carried?: readonly Carried[]; move?: BlockMove }): void {
  if (opts.external) logs.delete(noteId);
  else recordEditorChange(noteId, changes, opts.carried, opts.move);
}

/** The body is now known to be `length` long on both sides (opened, adopted from the server, reset). */
export function resetEditorChanges(noteId: string): void { logs.delete(noteId); }

/** `carried_anchors`: the anchors of paragraphs the person cut and pasted, or moved as blocks, within the note, at their
 *  places in the new text. A hint: the server takes a place only where the saved text has the anchor's words there
 *  (backend services/blockAnchors/mapping.ts). `moves`: the blocks moved, `from` in the base text and `at` in the new one,
 *  `movedAt` when (this device's clock); the server keeps what the two texts bear out (backend services/blockMoves/verified.ts). */
export type EditorBodyChange = { changes: unknown; device: string; carried_anchors?: Carried[]; moves?: Array<Moved & { at: number }> };

/**
 * Takes the edits made since the last take for a save that turns a `baseLength` text into a
 * `draftLength` one. Null when the log does not fit those lengths (then nothing is sent and the server
 * derives the change). Give the result back with `restoreEditorChanges` if the save did not go out.
 */
export function takeEditorChanges(noteId: string, baseLength: number, draftLength: number): { body: EditorBodyChange; taken: Edits } | null {
  const log = logs.get(noteId);
  if (!log) return null;
  logs.delete(noteId);
  const c: ChangeDesc = log.composed;
  if (c.length !== baseLength || c.newLength !== draftLength) return null;
  const { composed, blocks, carried } = log;
  const moves = (blocks?.moves ?? []).flatMap((m) => {
    const at = nowAt(blocks!.kept, m.from, m.len);
    return at === null ? [] : [{ ...m, at }];
  });
  return {
    body: { changes: composed.toJSON(), device: DEVICE, ...(carried.length > 0 ? { carried_anchors: carried } : {}), ...(moves.length > 0 ? { moves } : {}) },
    taken: { composed, blocks },
  };
}

/** The blocks of `taken` edits followed by `later` ones, both said of the taken edits' base. */
function blocksOfBoth(taken: Edits, later: Edits): Blocks | undefined {
  if (!taken.blocks && !later.blocks) return undefined;
  const before = taken.blocks?.kept ?? keptBy(taken.composed);
  // the later edits say their places in the text between the two
  const moved = (later.blocks?.moves ?? []).flatMap((m) => {
    const k = before.find((x) => x.now <= m.from && m.from + m.len <= x.now + x.len);
    return k ? [{ ...m, from: k.was + m.from - k.now }] : [];
  });
  return { kept: through(before, later.blocks?.kept ?? keptBy(later.composed)), moves: movesOver(taken.blocks?.moves ?? [], moved) };
}

/** A save that was taken but failed before the server saw it: later edits continue from it. */
export function restoreEditorChanges(noteId: string, taken: Edits, carried: readonly Carried[] = []): void {
  const later = logs.get(noteId);
  // The taken places are at the end of `taken`; the edits since moved them.
  const earlier = later ? carried.map((c) => ({ id: c.id, from: later.composed.mapPos(c.from, -1), to: later.composed.mapPos(c.to, 1) })).filter((c) => c.from < c.to) : [...carried];
  const newer = later?.carried ?? [];
  logs.set(noteId, {
    composed: later ? taken.composed.compose(later.composed) : taken.composed,
    blocks: later ? blocksOfBoth(taken, later) : taken.blocks,
    carried: [...earlier.filter((c) => !newer.some((n) => n.id === c.id)), ...newer],
  });
}
