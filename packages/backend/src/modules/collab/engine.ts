// The merge engine of a live-editing room: the one part that decides in what order two people's keystrokes
// land, and how a keystroke made against an older text moves over the ones that landed first.
//
// The room (room.ts) only talks to this interface, so another engine can replace the one below without touching
// permissions, saving or the channel. The browser has the mirror image (frontend modules/collab/engine.ts).
// Engine A is @codemirror/collab: one authority puts the updates in a single order and an update made against an
// older version is rebased over those accepted since (rebaseUpdates). Engine B (an Eg-walker prototype,
// docs/research/eg-walker-bench/report.md) is a later change; nothing here may assume A's way of working beyond
// this interface.

import { ROOM_LIMITS } from "./limits.js";
import { ChangeSet, Text } from "@codemirror/state";
import type { RoomUpdate as ContractRoomUpdate } from "@onden/contract";

/** `clientID` of an update nobody in the room typed: a save from another path (an AI edit, a ticked task). */
export const EXTERNAL_CLIENT = "external";

type RoomUpdate = ContractRoomUpdate<ChangeSet>;

export type ReceiveResult =
  | { ok: true; accepted: readonly ContractRoomUpdate<ChangeSet>[]; version: number }
  /** `too_old`: the room no longer holds the updates this base needs. `ahead`: a version the room has not reached.
   *  `bad_changes`: the changes do not fit the text. `too_large`: the text would pass the size a note may have. */
  | { ok: false; reason: "too_old" | "ahead" | "bad_changes" | "too_large" };

/** The authority side of one note's room. Versions count accepted updates from the room's start (0 = the text it opened with). */
export interface RoomEngine {
  readonly version: number;
  readonly doc: Text;
  /** Changes a client made against `baseVersion`, in the order it made them. Accepted ones come back in the order the room
   *  now has them, already moved over what landed since; an update the room already holds (a resend) is not in `accepted`.
   *  A held one is known by its place among this client's updates since `baseVersion` AND by being that very change: a list
   *  that has another change at that place is `bad_changes`, never "held". */
  receive(baseVersion: number, clientID: string, changes: readonly ChangeSet[]): ReceiveResult;
  /** A change that applies to the room's current text and was not typed in the room. */
  external(changes: ChangeSet): RoomUpdate;
  /** The updates after `version`, or null when the room has trimmed them (the client must start again from a join). */
  since(version: number): readonly ContractRoomUpdate<ChangeSet>[] | null;
}


/** How many sections a change is kept as (a stretch left alone, or one replaced): its size in memory, whatever it inserts. */
export const sectionsOf = (changes: ChangeSet): number => changes.desc.toJSON().length / 2;

const sectionsIn = (batch: readonly ChangeSet[]): number => batch.reduce((n, c) => n + sectionsOf(c), 0);

/** What applying `changes` to `text` costs, in characters: for each place it changes, the lines that place touches (they are rewritten) and
 *  what it inserts. Each place is two walks down the text's tree. */
function costOfApplying(changes: ChangeSet, text: Text): number {
  let cost = 0;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    const first = text.lineAt(fromA);
    cost += first.length + (toB - fromB);
    if (toA > first.to) cost += text.lineAt(toA).length;
  });
  return cost;
}

/**
 * A client's changes moved over the updates accepted since the version they were made against, one update at a time:
 * each one is mapped over every outstanding change in turn, and an update that is the client's own (already accepted:
 * a resend, or a batch that repeats what an earlier one carried) is dropped from the front instead of applied twice. Only
 * the very change the room holds: moved over the same updates, one at a time, it reads exactly as the room placed it. One
 * that does not is another change under the same place in the list, and the whole batch is refused (null would say "too
 * old"), so a sender is never told the room has words it does not have.
 *
 * One at a time, not over their composition as @codemirror/collab's rebaseUpdates does, and the browser takes the room's
 * updates one at a time too. Mapping over a composed change and mapping over its parts in turn break ties between
 * insertions at one place differently when a deletion is involved, so a client that took two updates in one step
 * and a server that rebased over both at once ended with the letters in another order (found by the randomized test).
 */
function rebase(clientID: string, pending: readonly ChangeSet[], over: readonly ContractRoomUpdate<ChangeSet>[]): ChangeSet[] | "too_old" | "bad_changes" {
  let queue = [...pending];
  // Moving one change over another costs their sections, and a moved change can have more of them than it came with: the work is counted as it
  // is done and the batch given up (none of it placed) past what a batch may ask, so no request holds the server's one thread for long.
  let work = 0;
  for (const o of over) {
    if (queue.length > 0 && o.clientID === clientID) {
      if (!sameChange(queue[0]!, o.changes)) return "bad_changes";
      queue = queue.slice(1);
      continue;
    }
    let foreign = o.changes;
    const moved: ChangeSet[] = [];
    for (const mine of queue) {
      work += sectionsOf(mine) + sectionsOf(foreign);
      if (work > ROOM_LIMITS.rebaseSections) return "too_old";
      moved.push(mine.map(foreign));
      foreign = foreign.map(mine, true);
    }
    queue = moved;
  }
  return queue;
}

const sameChange = (a: ChangeSet, b: ChangeSet): boolean => a.length === b.length && JSON.stringify(a.toJSON()) === JSON.stringify(b.toJSON());

/** Engine A: @codemirror/collab on the browser, a single ordered log with this rebase here. */
export function createCollabEngine(initial: string, { maxLength }: { maxLength: number }): RoomEngine {
  let doc = Text.of(initial.split("\n"));
  let trimmed = 0; // versions before this are gone from `log`
  const log: RoomUpdate[] = [];
  // Characters the kept updates insert: the log is held to a count AND to this, so an editor pasting large text again and again
  // cannot make one room hold thousands of copies of a whole note.
  const inserts: number[] = [];
  let keptChars = 0;
  const append = (update: RoomUpdate, applied?: Text): void => {
    log.push(update);
    // what the update weighs: the characters it inserts and its sections (kept whatever they insert)
    let chars = sectionsOf(update.changes) * ROOM_LIMITS.charsPerSection;
    update.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => { chars += inserted.length; });
    inserts.push(chars);
    keptChars += chars;
    doc = applied ?? update.changes.apply(doc);
    // The newest update always stays (a client one step behind can still catch up).
    let drop = 0;
    while (drop < log.length - 1 && (log.length - drop > ROOM_LIMITS.keptUpdates || keptChars > ROOM_LIMITS.keptChars)) keptChars -= inserts[drop++]!;
    if (drop > 0) { log.splice(0, drop); inserts.splice(0, drop); trimmed += drop; }
  };
  const version = () => trimmed + log.length;

  return {
    get version() { return version(); },
    get doc() { return doc; },
    receive(baseVersion, clientID, changes) {
      if (!Number.isInteger(baseVersion) || baseVersion < 0 || baseVersion > version()) return { ok: false, reason: "ahead" };
      if (baseVersion < trimmed) return { ok: false, reason: "too_old" };
      // Each ChangeSet starts from the text the one before it left; the first from the text at baseVersion.
      // The work is bounded before any of it is done: each change is moved over each update of someone else accepted since its
      // base (the client's own are only compared and dropped).
      const since = log.slice(baseVersion - trimmed);
      const foreign = since.reduce((n, o) => (o.clientID === clientID ? n : n + 1), 0);
      if (changes.length * foreign > ROOM_LIMITS.rebasePairs) return { ok: false, reason: "too_old" };
      let expected = baseLength(baseVersion);
      for (const c of changes) {
        if (c.length !== expected) return { ok: false, reason: "bad_changes" };
        expected = c.newLength;
      }
      if (sectionsIn(changes) > ROOM_LIMITS.batchSections) return { ok: false, reason: "too_large" };
      const rebased = rebase(clientID, changes, since);
      if (typeof rebased === "string") return { ok: false, reason: rebased };
      // moved changes may have more sections than they came with: what is applied and kept is bounded as placed
      if (sectionsIn(rebased) > ROOM_LIMITS.batchSections) return { ok: false, reason: "too_large" };
      // All or none: a batch that fails halfway must not leave its first half in the room. The changes are applied to a text of their own, and
      // what applying them costs is counted before each is applied: a change rewrites the lines it touches, so it costs their length (looked up in
      // the text it applies to, a walk down the tree: nothing here reads the whole text).
      let text = doc, cost = 0;
      const texts: Text[] = [];
      for (const u of rebased) {
        if (u.length !== text.length) return { ok: false, reason: "bad_changes" };
        if (u.newLength > maxLength) return { ok: false, reason: "too_large" };
        cost += costOfApplying(u, text);
        if (cost > ROOM_LIMITS.batchLineChars) return { ok: false, reason: "too_large" };
        text = u.apply(text);
        texts.push(text);
      }
      const accepted: RoomUpdate[] = rebased.map((changes) => ({ clientID, changes }));
      accepted.forEach((update, i) => append(update, texts[i]!));
      return { ok: true, accepted, version: version() };
    },
    external(changes) {
      if (changes.length !== doc.length) throw new RangeError("an outside change must start from the room's current text");
      const update = { clientID: EXTERNAL_CLIENT, changes };
      append(update);
      return update;
    },
    since(v) {
      if (v < trimmed || v > version()) return null;
      return log.slice(v - trimmed);
    },
  };

  /** The length of the text at `v` (kept versions only): the current length walked back through the newer updates. */
  function baseLength(v: number): number {
    let length = doc.length;
    for (let i = log.length - 1; i >= v - trimmed; i--) length = log[i]!.changes.length;
    return length;
  }
}
