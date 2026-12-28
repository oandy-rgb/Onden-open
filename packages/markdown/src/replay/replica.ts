// One copy of a text that several writers edit at once: each edit says which edits it was made on, and every copy that holds the same edits holds the
// same text, whatever order they reached it in (Eg-walker; same-place inserts in the order of docs/decisions/body-insert-order.md). The live-editing
// room's engine B and the browser's (modules/collab on both sides) are this class and nothing else of the merge.
//
//   const replica = new Replica({ base: "ab", heads: [], edits: [] });
//   replica.add([{ id: "c1:1", parents: [], ops: [[1, 0, "X"]] }]);   // → { ok: true, ops: [[[1, 0, "X"]]] }: what each did to this copy's text
//   replica.add([{ id: "c2:1", parents: [], ops: [[1, 0, "Y"]] }]);   // → { ok: true, ops: [[[2, 0, "Y"]]] }: made on "ab", placed in "aXb"
//
// PURE: no clock, randomness or I/O. It does not check an edit's shape (the room does, before it takes one in).
//
// What it holds is a WINDOW: the text at a critical version (every later edit was made after all of it) and the edits since. It moves that version
// forward by itself. There are two kinds of copy. The one that DECIDES (the room) bounds what it takes and may throw history away early. A
// FOLLOWER (the browser) takes what the deciding copy accepted: it refuses nothing for size, and never moves past the newest `recent` edits, which is
// as far back as the deciding copy lets a new edit reach, so whatever that one accepts still fits here.
import { TOO_COSTLY, Walker, type EditOp, type Identity, type Step } from "./walker.js";
import { UNFIT } from "./sequence.js";

/** `id` is `<writer>:<n>`, the writer's n-th edit (1, 2, …). `parents` are the ids of the edits it was made on (their heads). */
export type LiveEdit = { id: string; parents: string[]; ops: EditOp[] };

/** What an editor's list of its own unconfirmed edits needs beside it to be read as text and added to by someone without a copy of the
 *  graph (the leave record, frontend lib/data/roomLeave.ts): the list as changes of text (ChangeSet JSON), how many edits the editor has
 *  made, and what its next one is made on. */
export type ListGraph = { shown: unknown[]; made: number; heads: string[] };

/** A window, as it is handed to someone joining. `heads`: the ids of the base version. */
export type ReplicaSnapshot = { base: string; heads: string[]; edits: LiveEdit[] };

export const REPLICA_LIMITS = {
  /** An edit is taken only when one of its parents is among this many newest ones (or the window is no longer than this). */
  recent: 500,
  /** Past this many edits (or `characters` inserted) the window's start is moved forward, keeping the `recent` newest. */
  window: 1_000,
  characters: 2_000_000,
  /** A window that could not be moved forward takes nothing past this. */
  maxWindow: 6_000,
  maxCharacters: 4_000_000,
  /** The most all the edits of a window may have cost together (runs and steps looked at): what one person joining replays. Past half of it the
   *  deciding copy moves its window to the newest critical version. */
  work: 3_000_000,
  /** And the most the deciding copy replays to move it: the edits after that version. Where they cost more it waits for a newer one (the next
   *  edit made on every head), so no one request carries a replay of the window. */
  replay: 500_000,
  /** The most edits the deciding copy lets stand with nothing made on them (writers who have not seen each other). The next edit anyone makes names
   *  all of them, so both numbers stay well under what the room lets an edit name. Past `heads` a writer may not add a second one of its own;
   *  a writer with none standing (its edit was on its way while others' landed) still may, up to `headsOfAll`. */
  heads: 32,
  headsOfAll: 48,
} as const;

export type AddResult =
  /** For each edit, what it did to this copy's text: entries front to back, positions in the text as it was before that edit. */
  | { ok: true; ops: EditOp[][] }
  /** None of the batch was taken. `rejected`: the caller's `accept` said no. `unknown_parent`: made on something this copy does not hold (any more). `unfit`: does not fit the text it says it
   *  was made on. `too_costly`: more work than allowed. `full`: the window holds as much as it may. */
  | { ok: false; reason: "unknown_parent" | "unfit" | "too_costly" | "full" | "rejected" };

/** A record read three ways (see `Replica.render`). */
export type RenderResult =
  | {
      ok: true;
      /** All of the record. */
      screen: string;
      /** Only what is covered. */
      base: string;
      /** What is covered and what is the deliverer's own. */
      incoming: string;
      /** Whether one of the deliverer's own edits that is not covered yet leans on someone's words that are neither: it typed or deleted on a line
       *  of `screen` that holds such words (the line breaks at both ends count as the line's), or deleted some of them. Saving `incoming` would
       *  then misplace or lose words. */
      touchesUncovered: boolean;
    }
  | Extract<AddResult, { ok: false }>;

const writerOf = (id: string) => id.slice(0, id.lastIndexOf(":"));
const identityOf = (id: string): Identity => ({ origin: writerOf(id), seq: Number(id.slice(id.lastIndexOf(":") + 1)), ordinal: 0 });
const insertedBy = (edit: LiveEdit) => edit.ops.reduce((n, op) => n + op[2].length, 0);

export class Replica {
  private base: string;
  private baseHeads: string[];
  private edits: LiveEdit[] = [];
  private steps: Step[] = [];
  private at = new Map<string, number>();
  private headSet: Set<string>;
  private characters = 0;
  /** Positions of the edits that everything after them was made on, and that alone were the head when they were added: where the window may start
   *  anew (just after them). Ascending. */
  private critical: number[] = [];
  private walker: Walker;
  /** What the walker had counted after each edit: what replaying the ones after it costs. */
  private workAt: number[] = [];

  private readonly follower: boolean;
  private readonly moves: boolean;

  /** `moves`: whether this copy moves its window forward (a short-lived copy need not). */
  constructor(snapshot: ReplicaSnapshot, { follower = false, moves = true }: { follower?: boolean; moves?: boolean } = {}) {
    this.follower = follower;
    this.moves = moves;
    this.base = snapshot.base;
    this.baseHeads = [...snapshot.heads];
    this.headSet = new Set(snapshot.heads);
    this.walker = new Walker(this.base);
    for (const edit of snapshot.edits) {
      const step = this.stepOf(edit);
      if (!step) throw new RangeError("a snapshot whose edits do not follow from its base");
      this.walker.add(step);
      this.workAt.push(this.walker.work);
      this.keep(edit, step);
    }
  }

  /** Reads a record of typing (a window and every edit on it) as whoever receives it needs it: `covered` answers which edits are stored already,
   *  `own` which are the deliverer's. An edit left out of a text is not drawn and deletes nothing, and the others stay where they stand in the whole
   *  record, so copies that hold the same edits answer the same texts. A record the deciding copy would not hold (REPLICA_LIMITS) is refused, and
   *  `recent` looks at the order the edits are in: the same edits in another order may be refused.
   *
   *    Replica.render(record, (edit) => isStored(edit), (edit) => edit.id.startsWith(`${writer}:`));
   *    // → { ok: true, screen: "Intro and Ada", base: "Intro", incoming: "Intro and Ada", touchesUncovered: false }
   */
  static render(record: ReplicaSnapshot, covered: (edit: LiveEdit) => boolean, own: (edit: LiveEdit) => boolean): RenderResult {
    const replica = new Replica({ base: record.base, heads: record.heads, edits: [] }, { moves: false });
    const added = replica.add(record.edits);
    if (!added.ok) return added;
    const { walker } = replica;
    const stored = replica.edits.map(covered);
    const mine = replica.edits.map(own);
    const delivered = (i: number) => stored[i]! || mine[i]!;
    const pending = (i: number) => mine[i]! && !stored[i];
    const foreign = (i: number) => !delivered(i);
    return {
      ok: true,
      screen: walker.text(),
      base: walker.textOf((i) => stored[i]!),
      incoming: walker.textOf(delivered),
      touchesUncovered: walker.shareALine(pending, foreign) || replica.edits.some((_, i) => pending(i) && walker.deletedFrom(i).some(foreign)),
    };
  }

  /** What replaying this window has cost, in the unit of REPLICA_LIMITS.work: the deciding copy holds it at or under that, so what a newcomer
   *  replays is bounded by it too. */
  get work(): number {
    return this.walker.work;
  }

  /** The edits nothing else here was made on: the parents of the next edit made on this copy. */
  get heads(): string[] {
    return [...this.headSet];
  }

  snapshot(): ReplicaSnapshot {
    return { base: this.base, heads: [...this.baseHeads], edits: [...this.edits] };
  }

  /** Takes a batch, all or none. Each edit's parents are here already or earlier in the batch; an id is new. `maxWork` bounds this batch;
   *  `accept` sees what each edit did before the next is applied, and may turn the batch down. It is given the edit AS KEPT, whose parents are only
   *  the ones this copy holds: that is the form to pass on, or a follower that holds more (its own unsent edits, say, which a hostile writer can
   *  name in advance) would place the edit differently. */
  add(batch: readonly LiveEdit[], { maxWork = REPLICA_LIMITS.work as number, accept }: { maxWork?: number; accept?: (ops: EditOp[], kept: LiveEdit) => boolean } = {}): AddResult {
    const kept = this.edits.length;
    const before = { heads: new Set(this.headSet), critical: [...this.critical], characters: this.characters };
    const forget = () => {
      for (const edit of this.edits.splice(kept)) this.at.delete(edit.id);
      this.steps.length = kept;
      this.headSet = before.heads;
      this.critical = before.critical;
      this.characters = before.characters;
    };
    // What the edits' names alone can decide is decided before the walker is touched.
    let refused: Exclude<AddResult, { ok: true }>["reason"] | null = this.enlist(batch);
    if (refused) {
      forget();
      return { ok: false, reason: refused };
    }
    const mark = this.walker.mark();
    const ops: EditOp[][] = [];
    this.walker.limit = this.follower ? Infinity : Math.min(this.walker.work + maxWork, REPLICA_LIMITS.work);
    try {
      for (let i = kept; i < this.edits.length; i++) {
        const done = this.walker.apply(this.steps[i]!);
        this.workAt[i] = this.walker.work;
        if (accept && !accept(done, this.edits[i]!)) { refused = "rejected"; break; }
        ops.push(done);
      }
    } catch (error) {
      if (error !== UNFIT && error !== TOO_COSTLY) throw error;
      refused = error === UNFIT ? "unfit" : "too_costly";
    }
    this.walker.limit = Infinity;
    if (refused) {
      mark.undo();
      this.workAt.length = kept;
      forget();
      return { ok: false, reason: refused };
    }
    mark.keep();
    if (this.moves) this.moveForward();
    return { ok: true, ops };
  }

  /** Puts a batch into the graph of edits, or says why it may not be (the caller then takes back what went in). */
  private enlist(batch: readonly LiveEdit[]): "full" | "unknown_parent" | null {
    for (const edit of batch) {
      if (!this.follower && (this.edits.length >= REPLICA_LIMITS.maxWindow || this.characters + insertedBy(edit) > REPLICA_LIMITS.maxCharacters)) return "full";
      const step = this.stepOf(edit);
      if (!step) return "unknown_parent";
      this.keep({ ...edit, parents: [...new Set(edit.parents)].filter((id) => this.at.has(id) || this.baseHeads.includes(id)) }, step);
      if (!this.follower && this.tooManyHeads(step.identity.origin, edit.id)) return "full";
    }
    return null;
  }

  private tooManyHeads(writer: string, newest: string): boolean {
    if (this.headSet.size <= REPLICA_LIMITS.heads) return false;
    return this.headSet.size > REPLICA_LIMITS.headsOfAll || [...this.headSet].some((id) => id !== newest && writerOf(id) === writer);
  }

  /** The step an edit is in this window, or null when it cannot be placed. */
  private stepOf(edit: LiveEdit): Step | null {
    const parents: number[] = [];
    const onBase = new Set<string>();
    for (const id of new Set(edit.parents)) {
      const i = this.at.get(id);
      if (i !== undefined) parents.push(i);
      else if (this.baseHeads.includes(id)) onBase.add(id);
    }
    // With no parent in the window it must have been made on the whole base. (A parent that is in neither, beside one that is in the window, is one
    // from before the base: an ancestor already.)
    if (parents.length === 0 && this.baseHeads.some((id) => !onBase.has(id))) return null;
    if (!this.follower && this.edits.length > REPLICA_LIMITS.recent && !parents.some((i) => i >= this.edits.length - REPLICA_LIMITS.recent)) return null;
    return { identity: identityOf(edit.id), parents, ops: edit.ops };
  }

  private keep(edit: LiveEdit, step: Step): void {
    const i = this.edits.length;
    const newest = step.parents.reduce((a, b) => Math.max(a, b), -1);
    while (this.critical.length > 0 && this.critical.at(-1)! > newest) this.critical.pop();
    this.edits.push(edit);
    this.steps.push(step);
    this.at.set(edit.id, i);
    for (const id of edit.parents) this.headSet.delete(id);
    this.headSet.add(edit.id);
    this.characters += insertedBy(edit);
    if (this.headSet.size === 1) this.critical.push(i);
  }

  private moveForward(): void {
    const expensive = !this.follower && this.walker.work > REPLICA_LIMITS.work / 2;
    if (this.edits.length <= REPLICA_LIMITS.window && this.characters <= REPLICA_LIMITS.characters && !expensive) return;
    const last = this.edits.length - (expensive ? 1 : REPLICA_LIMITS.recent + 1);
    let cut: number | undefined;
    for (let k = this.critical.length - 1; k >= 0 && cut === undefined; k--) if (this.critical[k]! <= last) cut = this.critical[k];
    if (cut === undefined) return;
    if (!this.follower && this.walker.work - this.workAt[cut]! > REPLICA_LIMITS.replay) return;
    // read off the walker, not replayed: replaying up to the cut would cost the whole window again
    const text = this.walker.textAt(cut);
    const rest = this.edits.slice(cut + 1);
    this.base = text;
    this.baseHeads = [this.edits[cut]!.id];
    this.edits = [];
    this.steps = [];
    this.workAt = [];
    this.at = new Map();
    this.headSet = new Set(this.baseHeads);
    this.critical = [];
    this.characters = 0;
    this.walker = new Walker(text);
    for (const edit of rest) {
      // every one of them was made on the whole new base (that is what `critical` says), so only the parents after it are kept
      const step = { identity: identityOf(edit.id), parents: edit.parents.flatMap((id) => this.at.get(id) ?? []), ops: edit.ops };
      this.walker.add(step);
      this.workAt.push(this.walker.work);
      this.keep(edit, step);
    }
  }
}
