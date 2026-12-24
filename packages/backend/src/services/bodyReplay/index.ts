// The Eg-walker replay: several writers' edits of one note's text, made without seeing each other, merged into one text. Step 2 of the route
// (docs/architecture/proposals/eg-walker-step2-2026-12-20.md, batch 0). PURE: no database, no clock, no randomness, no import outside this folder
// but the edit's own shape; its one caller in the product is the shadow mode, which only compares (services/bodyShadow; guards/bodyReplayPure.guard.test.ts
// holds both). The merge people see is still services/eventLog/bodyMerge.ts.
//
//   const result = replayMerge({
//     base: { key: "g:…", text: "ab" },                    // any version's full text: the replay starts there, not at the note's creation
//     edits: [                                             // rows of note_body_edits, in any order
//       { key: "s:<node A>:7:1", parents: ["g:…"], ops: [[1, 0, "X"]] },
//       { key: "s:<node B>:3:1", parents: ["g:…"], ops: [[1, 0, "Y"]] },
//     ],
//   });                                                    // → { ok: true, text: "aXYb" }
//
// The contract the caller keeps: every edit reaches the base through its parents, and its positions are in the text that replaying its parents
// gives (for one parent: that version's text). A version the server merged (`lands = 'merged'`) is not such a text: its row names one of the two
// parents it came from, so a row based on it cannot be replayed from the rows alone (proposal §6). THE REPLAY CANNOT SEE THIS: given such rows it
// may answer ok with a wrong text, so the caller stops at a merged version. Each edit is given once: a repeated one is refused.
//
// What it promises: the text depends only on the set of edits, not on their order in the list or the order they arrived in. Where two writers
// insert at one point, the order is fixed by docs/decisions/body-insert-order.md. It decides NO conflicts: both sides' words are kept.
import { bodyEditOpsAreWellFormed, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { compareIdentity, mergeInOrder, type Identity, type Step } from "./merge.js";
import { UNFIT } from "./sequence.js";

/** One version's edit. `key` is the version's address, `s:<origin node>:<sequence>:<n>` (spine/noteVersions.ts): it is also who wins a tie. */
export type ReplayEdit = { key: string; parents: readonly string[]; ops: readonly BodyEditOp[] };

export type ReplayResult =
  | { ok: true; text: string }
  /** `too_large`: over the budget, nothing was computed. `edit_unsound`: an edit that does not fit what it says it was made on, or a history that
   *  is not one (an unknown parent, a cycle, a key that is not a version's, two edits of one identity). */
  | { ok: false; reason: "too_large" | "edit_unsound" };

/** How much one replay may take. `steps`: edits plus their `[pos, del, ins]` entries (time grows with the square of it at worst). `characters`: the
 *  base text plus everything inserted (memory). The numbers were measured: docs/research/eg-walker-bench/replay-budget.md. */
export const REPLAY_BUDGET = { steps: 6_000, characters: 2_000_000 };

const KEY = /^s:([^:]+):(\d+):(\d+)$/;
function identityOf(key: string): Identity | null {
  const m = KEY.exec(key);
  if (!m) return null;
  const identity = { origin: m[1]!.toLowerCase(), seq: Number(m[2]), ordinal: Number(m[3]) };
  return Number.isSafeInteger(identity.seq) && Number.isSafeInteger(identity.ordinal) ? identity : null;
}

export function replayMerge(input: { base: { key: string; text: string }; edits: readonly ReplayEdit[] }, budget = REPLAY_BUDGET): ReplayResult {
  const { base, edits } = input;
  // Every shape before any total: which reason is given must not depend on where in the list a bad edit stands.
  if (!edits.every((edit) => Array.isArray(edit.parents) && bodyEditOpsAreWellFormed(edit.ops))) return { ok: false, reason: "edit_unsound" };
  let steps = 0;
  let characters = base.text.length;
  for (const edit of edits) {
    steps += 1 + edit.ops.length;
    for (const op of edit.ops) characters += op[2].length;
  }
  if (steps > budget.steps || characters > budget.characters) return { ok: false, reason: "too_large" };

  const ordered = inCausalOrder(base.key, edits);
  const text = ordered && mergeInOrder(base.text, ordered);
  return text === null || text === UNFIT ? { ok: false, reason: "edit_unsound" } : { ok: true, text };
}

/** The edits, each after all its parents, a branch followed to its end before the next is started (the walk then changes sides as rarely as it
 *  can); parents as positions in the result, the base left out. Null when this is not a history. */
function inCausalOrder(baseKey: string, edits: readonly ReplayEdit[]): Step[] | null {
  type Node = { identity: Identity; edit: ReplayEdit; waiting: number; children: Node[]; at: number };
  const nodes = new Map<string, Node>();
  const identities = new Set<string>();
  for (const edit of edits) {
    const identity = identityOf(edit.key);
    if (!identity || edit.key === baseKey || edit.parents.length === 0) return null;
    identities.add(`${identity.origin}:${identity.seq}:${identity.ordinal}`);
    nodes.set(edit.key, { identity, edit, waiting: 0, children: [], at: -1 });
  }
  if (identities.size !== edits.length) return null;
  for (const node of nodes.values()) {
    for (const key of new Set(node.edit.parents)) {
      if (key === baseKey) continue;
      const parent = nodes.get(key);
      if (!parent) return null;
      parent.children.push(node);
      node.waiting++;
    }
  }
  // A stack: what was last made ready comes next. Pushed largest first, so ties start with the smallest (the order only affects speed).
  const lastFirst = (a: Node, b: Node) => compareIdentity(b.identity, a.identity);
  const ready = [...nodes.values()].filter((n) => n.waiting === 0).sort(lastFirst);
  const steps: Step[] = [];
  for (let node = ready.pop(); node; node = ready.pop()) {
    node.at = steps.length;
    const parents = node.edit.parents.flatMap((key) => (key === baseKey ? [] : [nodes.get(key)!.at]));
    steps.push({ identity: node.identity, parents, ops: node.edit.ops });
    for (const child of node.children.sort(lastFirst)) if (--child.waiting === 0) ready.push(child);
  }
  return steps.length === edits.length ? steps : null;
}
