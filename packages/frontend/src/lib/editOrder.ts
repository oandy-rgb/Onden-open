// The one order undo and redo of a page follow. Strokes (lib/ink/model), text boxes and pictures (lib/pageLayer) each keep
// their own stack; every step on any of them carries a number from here, so "undo" is the newest step of all of them and
// "redo" the oldest one taken back.
//
//   - A stack numbers each new edit with `record()` and each undone step with `takenBack()`; a redo keeps the edit's number.
//   - Steps made inside `group` share a number: one press takes all of them back.
//   - A new edit anywhere ends what could be redone anywhere: a stack offers a redo only while `canRedo(its takenBack)`.
//   - History lives with the notebook, not with what is on screen: a page that scrolls away keeps its steps (pageSession).
//   - A step that cannot be kept (the oldest of a full stack, a page whose drawing changed while away) is given up here, with
//     its whole group and everything older: `forget` / `forgetRedo`. No stack offers what would skip over it.

/** One stack, as the order reads it: the number of the step it would undo or redo next (null: none). */
export type OrderedStack = { undoSeq(): number | null; redoSeq(): number | null; undo(): unknown; redo(): unknown };

export class EditOrder {
  /** Numbers only ever compare within one order: the stacks of one notebook are given the same. */
  private clock = 0;
  private lastEdit = 0;
  private grouped: number | null = null;

  private floor = 0;
  private redoLimit = Infinity;

  /** The number of a new edit. */
  record(): number {
    this.redoLimit = Infinity;
    this.lastEdit = this.grouped ?? ++this.clock;
    return this.lastEdit;
  }

  /** When a step was undone. */
  takenBack(): number { return ++this.clock; }

  /** Whether a step undone at `takenBack` can still be redone. */
  canRedo(takenBack: number): boolean { return takenBack > this.lastEdit; }

  /** The step `seq` is gone: neither it nor anything older can be undone. */
  forget(seq: number): void { this.floor = Math.max(this.floor, seq); }
  /** The undone step `seq` is gone: neither it nor anything after it can be redone. */
  forgetRedo(seq: number): void { this.redoLimit = Math.min(this.redoLimit, seq); }
  undoable(seq: number): boolean { return seq > this.floor; }
  redoable(seq: number, takenBack: number): boolean { return seq < this.redoLimit && this.canRedo(takenBack); }

  /** Read before `record`, for an edit that may be called off (a drag cancelled, a box left empty). */
  get mark(): number { return this.lastEdit; }
  /** The edit `seq` never happened: what could be redone before it still can. */
  unrecord(seq: number, mark: number): void { if (this.lastEdit === seq) this.lastEdit = mark; }

  /** Make several edits one step. */
  group<T>(edits: () => T): T {
    if (this.grouped !== null) return edits();
    this.grouped = ++this.clock;
    try { return edits(); } finally { this.grouped = null; }
  }
}

function step(stacks: readonly OrderedStack[], direction: "undo" | "redo"): boolean {
  const seqOf = (stack: OrderedStack) => (direction === "undo" ? stack.undoSeq() : stack.redoSeq());
  const numbers = stacks.map(seqOf).filter((n): n is number => n !== null);
  if (numbers.length === 0) return false;
  const next = direction === "undo" ? Math.max(...numbers) : Math.min(...numbers);
  // A stack can hold several steps of one group; `false` from it ends the loop even if the number stays.
  for (const stack of stacks) while (seqOf(stack) === next) if (stack[direction]() === false) break;
  return true;
}

export const undoNewest = (stacks: readonly OrderedStack[]): boolean => step(stacks, "undo");
export const redoNext = (stacks: readonly OrderedStack[]): boolean => step(stacks, "redo");
export const canUndoAny = (stacks: readonly OrderedStack[]): boolean => stacks.some((stack) => stack.undoSeq() !== null);
export const canRedoAny = (stacks: readonly OrderedStack[]): boolean => stacks.some((stack) => stack.redoSeq() !== null);
