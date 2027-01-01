// The merge engine of a live-editing room: the one part that decides where two people's keystrokes land, and what a keystroke made against an older
// text becomes on the newer one. The room (room.ts) only talks to `RoomEngine`: it hands over what a client sent, as it arrived, and gets back what
// that did to the room's text (a ChangeSet, for saving and carets) and what to tell the others. The browser has the mirror image
// (frontend modules/collab/engine.ts), and the two sides of one engine agree on what travels; nothing else reads it.
//
// Engine A (the default) is @codemirror/collab: the room puts the updates in one order and an update made against an older version is rebased over
// those accepted since. Engine B (ONDEN_COLLAB_ENGINE=eg-walker, experiment) is Eg-walker: an edit says which edits it was made on and the room
// only checks, forwards and keeps it; every copy merges the same edits into the same text (@onden/markdown/replay).

import { ROOM_LIMITS } from "./limits.js";
import type { CollabEngineKind } from "../../services/collabFlag.js";
import { ChangeSet, Text } from "@codemirror/state";
import { liveEditOf, Replica, StoredWindow, type EditOp, type LiveEdit, type ReplicaSnapshot } from "@onden/markdown/replay";
import { grewPastCap } from "@onden/markdown/contract";
import { bodyEditOpsAreWellFormed } from "../../spine/bodyEditOps.js";

/** `clientID` of an update nobody in the room typed: a save from another path (an AI edit, a ticked task). */
export const EXTERNAL_CLIENT = "external";

/** One update the room accepted: what it did to the room's text, and what the clients are told (their engine's own form). */
export type RoomUpdate = { clientID: string; changes: ChangeSet; wire: unknown;
  /** Which of its writer's edits this is, 1, 2, … (engine B only: engine A does not number them). */
  n?: number };

export type ReceiveResult =
  | { ok: true; accepted: readonly RoomUpdate[]; version: number }
  /** `too_old`: the room no longer holds the updates this base needs. `ahead`: a version the room has not reached.
   *  `bad_changes`: the changes do not fit the text. `too_large`: the text would pass the size a note may have. */
  | { ok: false; reason: "too_old" | "ahead" | "bad_changes" | "too_large" };

/** The authority side of one note's room. Versions count accepted updates from the room's start (0 = the text it opened with). */
export interface RoomEngine {
  /** What a page must say it follows to join, and is told it is following: absent for engine A, which every page does. */
  readonly follows?: "eg-walker";
  /** Whether a request that alone took more than a second's share of the server keeps its sender out until that is earned (room.ts collabWork). */
  readonly holdsDearSenders?: true;
  /** What someone joining needs besides the text to follow what comes next (engine B: the edits still in play). */
  history(): ReplicaSnapshot | undefined;
  /** Engine B: where a joiner's record of its own typing begins (CollabJoin `typing.start`). The room says how far the note holds its text. */
  readonly typing?: Pick<StoredWindow, "saved" | "kept">;
  readonly version: number;
  readonly doc: Text;
  /** What a client sent, in the order it made it, having taken in the room up to `baseVersion`. Accepted ones come back in the order the room
   *  now has them, as they changed the room's text; an update the room already holds (a resend) is not in `accepted`. A list may be sent
   *  again (the hand-back of an editor that left): engine A knows a held entry by its place among this client's updates since `baseVersion`
   *  AND by being that very change; engine B by its id AND by being sent as it was the first time. Another change or edit under a held place
   *  or id is `bad_changes`, so a sender is never told the room has words it does not have. */
  receive(baseVersion: number, clientID: string, sent: readonly unknown[]): ReceiveResult;
  /** A change that applies to the room's current text and was not typed in the room. `writer`: the name engine B makes its edit under
   *  (spine/typingMarks.ts storedWriter). */
  external(changes: ChangeSet, writer?: string): RoomUpdate;
  /** The updates after `version`, or null when the room has trimmed them (the client must start again from a join). */
  since(version: number): readonly RoomUpdate[] | null;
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
function rebase(clientID: string, pending: readonly ChangeSet[], over: readonly RoomUpdate[]): ChangeSet[] | "too_old" | "bad_changes" {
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
const sameChange = (a: ChangeSet, b: ChangeSet): boolean => a.length === b.length && JSON.stringify(a.toJSON()) === JSON.stringify(b.toJSON());

/** Engine A: @codemirror/collab on the browser, a single ordered log with this rebase here. */
export function createCollabEngine(initial: string, { maxLength }: { maxLength: number }): RoomEngine {
  let doc = Text.of(initial.split("\n"));
  const log = updateLog();
  const wired = (clientID: string, changes: ChangeSet): RoomUpdate => ({ clientID, changes, wire: changes.toJSON() });

  return {
    history: () => undefined,
    get version() { return log.version(); },
    get doc() { return doc; },
    receive(baseVersion, clientID, sent) {
      const refusal = log.refusal(baseVersion);
      if (refusal) return { ok: false, reason: refusal };
      let changes: ChangeSet[];
      try { changes = sent.map((c) => (c instanceof ChangeSet ? c : ChangeSet.fromJSON(c))); }
      catch { return { ok: false, reason: "bad_changes" }; }
      // Each ChangeSet starts from the text the one before it left; the first from the text at baseVersion.
      // The work is bounded before any of it is done: each change is moved over each update of someone else accepted since its
      // base (the client's own are only compared and dropped).
      const since = log.after(baseVersion);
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
      for (const u of rebased) {
        if (u.length !== text.length) return { ok: false, reason: "bad_changes" };
        if (grewPastCap(u.newLength, doc.length, maxLength)) return { ok: false, reason: "too_large" };
        cost += costOfApplying(u, text);
        if (cost > ROOM_LIMITS.batchLineChars) return { ok: false, reason: "too_large" };
        text = u.apply(text);
      }
      const accepted = rebased.map((c) => wired(clientID, c));
      doc = text;
      accepted.forEach((u) => log.append(u));
      return { ok: true, accepted, version: log.version() };
    },
    external(changes) {
      if (changes.length !== doc.length) throw new RangeError("an outside change must start from the room's current text");
      const update = wired(EXTERNAL_CLIENT, changes);
      doc = changes.apply(doc);
      log.append(update);
      return update;
    },
    since: log.since,
  };

  /** The length of the text at `v` (kept versions only): the current length walked back through the newer updates. */
  function baseLength(v: number): number {
    const newer = log.after(v);
    return newer.length > 0 ? newer[0]!.changes.length : doc.length;
  }
}

const changeSetOf = (ops: readonly EditOp[], length: number): ChangeSet =>
  ChangeSet.of(ops.map(([pos, del, ins]) => ({ from: pos, to: pos + del, insert: Text.of(ins.split("\n")) })), length);

const MAX_PARENTS = 64;
const MAX_ID = 80;

/** What an engine B client sent, or null when it is not a list of edits of its own: `<client>:<n>`, the ids it was made on, well-formed entries. */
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

/** Engine B: Eg-walker. The room does not move anyone's edit: it keeps the edits (a Replica), checks each against what it says it was made on, and
 *  works out what it did to the room's own text, for saving and carets. */
function createEgWalkerEngine(initial: string, { maxLength }: { maxLength: number }): RoomEngine {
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
    follows: "eg-walker",
    holdsDearSenders: true,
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

export const createRoomEngine = (kind: CollabEngineKind, initial: string, options: { maxLength: number }): RoomEngine =>
  kind === "eg-walker" ? createEgWalkerEngine(initial, options) : createCollabEngine(initial, options);
