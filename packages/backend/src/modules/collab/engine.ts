// The merge engine of a live-editing room: the one part that decides where two people's keystrokes land, and what a keystroke made against an older
// text becomes on the newer one. The room (room.ts) only talks to `RoomEngine`: it hands over what a client sent, as it arrived, and gets back what
// that did to the room's text (a ChangeSet, for saving and carets) and what to tell the others. The browser has the mirror image
// (frontend modules/collab/engine.ts), and the two sides of one engine agree on what travels; nothing else reads it.
//
// The engine is Eg-walker: an edit says which edits it was made on and the room only checks, forwards and keeps it; every copy merges the same
// edits into the same text (@onden/markdown/replay).

import { ROOM_LIMITS } from "./limits.js";
import { ChangeSet, Text } from "@codemirror/state";
import { liveEditOf, Replica, StoredWindow, type EditOp, type LiveEdit, type ReplicaSnapshot } from "@onden/markdown/replay";
import { grewPastCap } from "@onden/markdown/contract";
import { bodyEditOpsAreWellFormed } from "../../spine/bodyEditOps.js";

/** `clientID` of an update nobody in the room typed: a save from another path (an AI edit, a ticked task). */
export const EXTERNAL_CLIENT = "external";

/** One update the room accepted: what it did to the room's text, and what the clients are told (the engine's own form). */
export type RoomUpdate = { clientID: string; changes: ChangeSet; wire: unknown;
  /** Which of its writer's edits this is, 1, 2, … (an outside change has none). */
  n?: number };

export type ReceiveResult =
  | { ok: true; accepted: readonly RoomUpdate[]; version: number }
  /** `too_old`: the room no longer holds the updates this base needs. `ahead`: a version the room has not reached.
   *  `bad_changes`: the changes do not fit the text. `too_large`: the text would pass the size a note may have. */
  | { ok: false; reason: "too_old" | "ahead" | "bad_changes" | "too_large" };

/** The authority side of one note's room. Versions count accepted updates from the room's start (0 = the text it opened with). */
export interface RoomEngine {
  /** What someone joining needs besides the text to follow what comes next: the edits still in play. */
  history(): ReplicaSnapshot;
  /** Where a joiner's record of its own typing begins (CollabJoin `typing.start`). The room says how far the note holds its text. */
  readonly typing: Pick<StoredWindow, "saved" | "kept">;
  readonly version: number;
  readonly doc: Text;
  /** What a client sent, in the order it made it, having taken in the room up to `baseVersion`. Accepted ones come back in the order the room
   *  now has them, as they changed the room's text; an update the room already holds (a resend) is not in `accepted`. A list may be sent
   *  again (the hand-back of an editor that left): a held edit is known by its id AND by being sent as it was the first time. Another edit under a
   *  held id is `bad_changes`, so a sender is never told the room has words it does not have. */
  receive(baseVersion: number, clientID: string, sent: readonly unknown[]): ReceiveResult;
  /** A change that applies to the room's current text and was not typed in the room. `writer`: the name the engine makes its edit under
   *  (spine/typingMarks.ts storedWriter). */
  external(changes: ChangeSet, writer?: string): RoomUpdate;
  /** The updates after `version`, or null when the room has trimmed them (the client must start again from a join). */
  since(version: number): readonly RoomUpdate[] | null;
}


/** How many sections a change is kept as (a stretch left alone, or one replaced): its size in memory, whatever it inserts. */
export const sectionsOf = (changes: ChangeSet): number => changes.desc.toJSON().length / 2;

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

/** The accepted updates a room keeps for clients a little behind, held to a count and to what they weigh, so an editor pasting large text again and
 *  again cannot make one room hold thousands of copies of a whole note. */
function updateLog() {
  let trimmed = 0; // versions before this are gone from `log`
  const log: RoomUpdate[] = [];
  const weights: number[] = [];
  let kept = 0;
  const version = () => trimmed + log.length;
  return {
    get trimmed() { return trimmed; },
    version,
    /** The kept updates after `v` (a kept version). */
    after: (v: number) => log.slice(v - trimmed),
    append(update: RoomUpdate): void {
      log.push(update);
      // what the update weighs: the characters it inserts and its sections (kept whatever they insert)
      let chars = sectionsOf(update.changes) * ROOM_LIMITS.charsPerSection;
      update.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => { chars += inserted.length; });
      weights.push(chars);
      kept += chars;
      // The newest update always stays (a client one step behind can still catch up).
      let drop = 0;
      while (drop < log.length - 1 && (log.length - drop > ROOM_LIMITS.keptUpdates || kept > ROOM_LIMITS.keptChars)) kept -= weights[drop++]!;
      if (drop > 0) { log.splice(0, drop); weights.splice(0, drop); trimmed += drop; }
    },
    since: (v: number): RoomUpdate[] | null => (v < trimmed || v > version() ? null : log.slice(v - trimmed)),
    /** The version a request names: refused when this log cannot go on from it. */
    refusal(v: number): "ahead" | "too_old" | null {
      if (!Number.isInteger(v) || v < 0 || v > version()) return "ahead";
      return v < trimmed ? "too_old" : null;
    },
  };
}
const changeSetOf = (ops: readonly EditOp[], length: number): ChangeSet =>
  ChangeSet.of(ops.map(([pos, del, ins]) => ({ from: pos, to: pos + del, insert: Text.of(ins.split("\n")) })), length);

const MAX_PARENTS = 64;
const MAX_ID = 80;

/** What a client sent, or null when it is not a list of edits of its own: `<client>:<n>`, the ids it was made on, well-formed entries. */
function liveEdits(clientID: string, sent: readonly unknown[]): (LiveEdit & { n: number })[] | null {
  const out: (LiveEdit & { n: number })[] = [];
  for (const raw of sent) {
    const { id, parents, ops } = (raw ?? {}) as Partial<Record<keyof LiveEdit, unknown>>;
    if (typeof id !== "string" || id.length > MAX_ID || !id.startsWith(`${clientID}:`)) return null;
    const n = Number(id.slice(clientID.length + 1));
    if (!Number.isSafeInteger(n) || n < 1 || id !== `${clientID}:${n}`) return null;
    if (!Array.isArray(parents) || parents.length > MAX_PARENTS || !parents.every((p) => typeof p === "string" && p.length <= MAX_ID)) return null;
    if (!bodyEditOpsAreWellFormed(ops) || ops.length === 0) return null;
    out.push({ id, parents: parents as string[], ops, n });
  }
  return out;
}

/** Whether a resent edit reads as the page sent it the first time (their ids already match). */
const sameEdit = (a: LiveEdit, b: LiveEdit): boolean =>
  a.parents.length === b.parents.length && a.parents.every((p, i) => p === b.parents[i])
  && a.ops.length === b.ops.length && a.ops.every((op, i) => op.every((value, k) => value === b.ops[i]![k]));

/** Eg-walker. The room does not move anyone's edit: it keeps the edits (a Replica), checks each against what it says it was made on, and
 *  works out what it did to the room's own text, for saving and carets. */
export function createRoomEngine(initial: string, { maxLength }: { maxLength: number }): RoomEngine {
  let doc = Text.of(initial.split("\n"));
  let replica = new Replica({ base: doc.toString(), heads: [], edits: [] });
  const log = updateLog();
  // (the text the room opens on is the note's)
  const typing = new StoredWindow({ base: doc.toString(), heads: [], edits: [] });
  /** How many edits of each editor the room holds: theirs are numbered from 1, without gaps. */
  const taken = new Map<string, number>();
  /** Each kept update's edit as its page sent it: the replica keeps only the parents it holds. */
  const firstSent = new WeakMap<RoomUpdate, LiveEdit>();
  let outside = 0;

  return {
    history: () => replica.snapshot(),
    typing,
    get version() { return log.version(); },
    get doc() { return doc; },
    receive(baseVersion, clientID, sent) {
      const refusal = log.refusal(baseVersion);
      if (refusal) return { ok: false, reason: refusal };
      // The size is asked before anything is read: every entry and parent is work and memory here and in every copy.
      let size = 0;
      for (const raw of sent) {
        const edit = raw as { parents?: unknown; ops?: unknown } | null;
        size += (Array.isArray(edit?.ops) ? edit.ops.length : 0) + (Array.isArray(edit?.parents) ? edit.parents.length : 0);
      }
      if (size > ROOM_LIMITS.batchSections) return { ok: false, reason: "too_large" };
      const edits = liveEdits(clientID, sent);
      if (!edits) return { ok: false, reason: "bad_changes" };
      let have = taken.get(clientID) ?? 0;
      // What the page can be sending again: its edits taken since the version it had taken in, and those earlier in this batch.
      const held = new Map(log.after(baseVersion).filter((u) => u.clientID === clientID).map((u) => [(u.wire as LiveEdit).id, firstSent.get(u)]));
      const fresh: LiveEdit[] = [];
      for (const { n, ...edit } of edits) {
        if (n <= have) { // a resend, or a batch that repeats what an earlier one carried: dropped only if it is that very edit
          const first = held.get(edit.id);
          if (!first || !sameEdit(first, edit)) return { ok: false, reason: "bad_changes" };
          continue;
        }
        if (n !== have + 1) return { ok: false, reason: "bad_changes" };
        have = n;
        held.set(edit.id, edit);
        fresh.push(edit);
      }
      const accepted: RoomUpdate[] = [];
      let text = doc, cost = 0, tooLarge = false;
      const result = replica.add(fresh, {
        maxWork: ROOM_LIMITS.batchWork,
        accept: (ops, kept) => {
          const changes = changeSetOf(ops, text.length);
          cost += costOfApplying(changes, text);
          if (grewPastCap(changes.newLength, doc.length, maxLength) || cost > ROOM_LIMITS.batchLineChars) { tooLarge = true; return false; }
          text = changes.apply(text);
          const update = { clientID, changes, wire: kept, n: Number(kept.id.slice(clientID.length + 1)) };
          firstSent.set(update, held.get(kept.id)!);
          accepted.push(update);
          return true;
        },
      });
      if (!result.ok) {
        if (tooLarge || result.reason === "too_costly") return { ok: false, reason: "too_large" };
        return { ok: false, reason: result.reason === "unfit" ? "bad_changes" : "too_old" };
      }
      doc = text;
      taken.set(clientID, have);
      accepted.forEach((u) => { log.append(u); typing.took(log.version(), u.wire as LiveEdit); });
      return { ok: true, accepted, version: log.version() };
    },
    external(changes, writer = EXTERNAL_CLIENT) {
      if (changes.length !== doc.length) throw new RangeError("an outside change must start from the room's current text");
      const edit = liveEditOf(writer, ++outside, replica.heads, changes, doc);
      doc = changes.apply(doc);
      // An outside save cannot be refused. A full window starts anew after it: it was made on every head, so it is a fair new base.
      if (!replica.add([edit]).ok) replica = new Replica({ base: doc.toString(), heads: [edit.id], edits: [] });
      const update = { clientID: EXTERNAL_CLIENT, changes, wire: edit };
      log.append(update);
      typing.took(log.version(), edit);
      return update;
    },
    since: log.since,
  };
}
