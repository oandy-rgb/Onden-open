// The exhaustive walk of stampedExhaustive.test.ts, shared with stampedExhaustivePlanted.test.ts (which runs it with a bug planted into the merge core and must
// see it fail) and stampedLifeAlgebra.test.ts (which collects every state it reaches). What the walk does and why its pruning keeps every class of
// interleavings: the header of stampedExhaustive.test.ts. Pure memory; no database.
import type { Rng } from "../distSim/rng.js";
import { StampedWorld, type Msg, type SimNode } from "./world.js";
import { CARD, NOTE, applyStampedOp, resetUnique, type OpKind } from "./domain.js";
import { checkAgainstOracle, checkCausality, checkConvergence, checkNoLoss, checkOrderFree, checkViewsNow } from "./runner.js";
import { checkAcrossDeletes } from "../stampedPlanted/checks.js";
import { effectiveUnit, parseAddress, rescue, rowOf, writeField } from "../../../spine/stampedMerge/store.js";

/** No randomness anywhere: the network hands messages over oldest first and never loses one; checkOrderFree's replay order is this fixed permutation. */
export const FIXED: Rng = { next: () => 0, int: () => 0, pick: (xs) => xs[0]!, chance: () => false };

/**
 * What one exhaustive run is made of: the world every interleaving starts from (the messages it already holds are delivered and never offered again),
 * the local changes a node may make on what it holds, and how a settled run is judged. The two halves below (one note; a tree of notes) are two of these.
 */
export type Alphabet<Op> = {
  nodes: number;
  ops: number;
  /** A fresh world, after anything every node holds from the start. */
  start(): StampedWorld;
  choices(n: SimNode): Op[];
  apply(w: StampedWorld, n: SimNode, op: Op): void;
  /** Brings every node to hold everything (`StampedWorld.settle`, or a cheaper way that reaches the same: the tree half). */
  settle(w: StampedWorld, delivered: ReadonlySet<number>): void;
  failures(w: StampedWorld): string[];
  /** Told every settled run, for counting what the runs reached. */
  observe?(w: StampedWorld): void;
  name(op: Op): string;
  /** Every node starts alike (none holds anything, and every check treats them the same): the first change is made on n0 only. */
  alikeAtStart: boolean;
  /**
   * Deliver a message one unit at a time (proposal §6.2 「送達」: only part of a local change arrives; a rename's title without its slug): each item of a message
   * (one unit, of one row and one field, `*` or `*dismissed`) is its own delivery, in any order. Without it a message arrives whole.
   */
  pieces?: boolean;
  /**
   * Checked after EVERY action (each local change and each delivery, the deliveries after the last change too), not only once a run is settled: what a node shows
   * mid-run (runner.ts checkViewsNow). With it the walk goes on delivering after the last change, until every node holds every message.
   */
  stepFailures?(w: StampedWorld): string[];
};
/** `item`: with `pieces`, which unit of the message (its index in `items`); without, the whole message. */
export type Act<Op> = { t: "op"; node: number; op: Op } | { t: "deliver"; msg: number; item?: number };
const deliverAct = (w: StampedWorld, a: { msg: number; item?: number }) => { const m = w.sent[a.msg]!; w.ingest(w.node(m.to), a.item === undefined ? m.items : [m.items[a.item]!]); };
const deliveryKey = (a: { msg: number; item?: number }) => (a.item === undefined ? `${a.msg}` : `${a.msg}/${a.item}`);

/** The world after a list of actions (before settling). */
export function replay<Op>(alpha: Alphabet<Op>, acts: readonly Act<Op>[]): StampedWorld {
  const w = alpha.start();
  for (const a of acts) {
    if (a.t === "op") alpha.apply(w, w.nodes[a.node]!, a.op);
    else deliverAct(w, a);
  }
  return w;
}
const nodeOf = <Op,>(a: Act<Op>, sent: readonly Msg[]): number => (a.t === "op" ? a.node : Number(sent[a.msg]!.to.slice(1)));

/** The actions possible after `acts` on world `w`, less those a lower-node neighbour makes equivalent (see the file header). */
function next<Op>(alpha: Alphabet<Op>, acts: readonly Act<Op>[], w: StampedWorld, opsLeft: number, sentBefore: number, firstMsg: number): Act<Op>[] {
  const out: Act<Op>[] = [];
  if (opsLeft > 0) for (const n of w.nodes) for (const op of alpha.choices(n)) out.push({ t: "op", node: Number(n.id.slice(1)), op });
  const delivered = new Set(acts.flatMap((a) => (a.t === "deliver" ? [deliveryKey(a)] : [])));
  w.sent.forEach((m, i) => {
    if (i < firstMsg || m.to === "*") return;
    if (!alpha.pieces) { if (!delivered.has(`${i}`)) out.push({ t: "deliver", msg: i }); return; }
    m.items.forEach((_, k) => { if (!delivered.has(`${i}/${k}`)) out.push({ t: "deliver", msg: i, item: k }); });
  });
  const last = acts[acts.length - 1];
  if (!last) return out;
  const lastNode = nodeOf(last, w.sent);
  // a delivery of a message the last action sent depends on it; every other action on another node commutes with it
  const madeByLast = (a: Act<Op>) => a.t === "deliver" && last.t === "op" && a.msg >= sentBefore;
  return out.filter((a) => nodeOf(a, w.sent) >= lastNode || madeByLast(a));
}

export type Failure<Op> = { acts: Act<Op>[]; failures: string[]; /** the failures no known issue accounts for */ newClass: string[] };
/** Every interleaving up to `alpha.ops` local changes; each prefix that ends in a local change is settled and checked. `known` says which failures of a run are a known issue's. */
/**
 * `shard`: walk only every `count`-th subtree below the actions at depth SHARD_DEPTH, starting with the `index`-th, so `count` processes together walk every
 * interleaving (the shorter prefixes are walked, and checked, by every shard). For the sizes that take hours in one process.
 */
const SHARD_DEPTH = 3;
export function explore<Op>(alpha: Alphabet<Op>, known: (w: StampedWorld) => (failure: string) => boolean, o: { stopAtFirst?: boolean; shard?: { index: number; count: number } } = {}): { interleavings: number; checked: number; failing: Failure<Op>[] } {
  let interleavings = 0, checked = 0;
  const failing: Failure<Op>[] = [];
  const start = alpha.start(), firstMsg = start.sent.length;
  // `w` is the world after `acts` (a fork of its parent's with the last action applied: the same as replaying them, without replaying)
  let subtrees = 0;
  const walk = (w: StampedWorld, acts: Act<Op>[], opsLeft: number, sentBefore: number) => {
    if (o.shard && acts.length === SHARD_DEPTH && subtrees++ % o.shard.count !== o.shard.index) return;
    interleavings++;
    const sentNow = w.sent.length;
    if (alpha.stepFailures && acts.length) {
      const failures = alpha.stepFailures(w);
      if (failures.length) { const isKnown = known(w); failing.push({ acts: [...acts], failures, newClass: failures.filter((f) => !isKnown(f)) }); if (o.stopAtFirst) return; }
    }
    const after = next(alpha, acts, w, opsLeft, sentBefore, firstMsg);
    if (acts[acts.length - 1]?.t === "op") {
      checked++;
      const settled = w.fork();
      const done = new Set(acts.flatMap((a) => (a.t === "deliver" ? [deliveryKey(a)] : [])));
      const whole = w.sent.flatMap((m, i) => (done.has(`${i}`) || (m.items.length && m.items.every((_, k) => done.has(`${i}/${k}`))) ? [i] : []));
      alpha.settle(settled, new Set([...Array(firstMsg).keys(), ...whole]));
      const failures = alpha.failures(settled);
      alpha.observe?.(settled);
      if (failures.length) { const isKnown = known(settled); failing.push({ acts: [...acts], failures, newClass: failures.filter((f) => !isKnown(f)) }); }
    }
    // a delivery after the last change only changes the order settle() delivers in, which checkOrderFree covers; unless every step is checked, where what a
    // node shows while it holds part of the messages is the question
    if ((opsLeft === 0 && !alpha.stepFailures) || (o.stopAtFirst && failing.length)) return;
    for (const a of acts.length === 0 && alpha.alikeAtStart ? after.filter((x) => x.t === "op" && x.node === 0) : after) {
      if (o.stopAtFirst && failing.length) return;
      const child = w.fork();
      if (a.t === "op") alpha.apply(child, child.nodes[a.node]!, a.op);
      else deliverAct(child, a);
      walk(child, [...acts, a], a.t === "op" ? opsLeft - 1 : opsLeft, a.t === "op" ? sentNow : sentBefore);
    }
  };
  walk(start, [], alpha.ops, firstMsg);
  return { interleavings, checked, failing };
}

export const describeActs = <Op,>(alpha: Alphabet<Op>, acts: readonly Act<Op>[]) => {
  const sent = replay(alpha, acts).sent;
  const part = (a: { msg: number; item?: number }) => (a.item === undefined ? "" : ` (${parseAddress(sent[a.msg]!.items[a.item]![0]).field} only)`);
  return acts.map((a) => (a.t === "op" ? `n${a.node}:${alpha.name(a.op)}` : `deliver ${sent[a.msg]!.from}→${sent[a.msg]!.to}${part(a)}`)).join(", ");
};
/** The printed account of a run: how many interleavings, how many failed, and the failures grouped by what failed (numbers and names of nodes blanked). */
export function report<Op>(label: string, alpha: Alphabet<Op>, r: ReturnType<typeof explore<Op>>): void {
  const shortest = [...r.failing].sort((a, b) => a.acts.length - b.acts.length)[0];
  console.info(`[stampedExhaustive] ${label}, ${alpha.nodes} nodes, ${alpha.ops} changes: ${r.interleavings} interleavings walked, ${r.checked} runs settled and checked, ${r.failing.length} failing` +
    (shortest ? `; shortest failing (${shortest.acts.length} actions): ${describeActs(alpha, shortest.acts)} — ${shortest.failures[0]}` : ""));
  const byKind = new Map<string, number>();
  for (const f of r.failing) for (const k of new Set(f.failures.map((x) => x.replace(/n\d+|#\d+|\d+/g, "·")))) byKind.set(k, (byKind.get(k) ?? 0) + 1);
  if (byKind.size) console.info(`[stampedExhaustive] ${label}: failing interleavings by what failed:\n${[...byKind].sort(([, a], [, b]) => b - a).map(([k, n]) => `  ${String(n).padStart(6)}  ${k}`).join("\n")}`);
}


// ── the one-note half ────────────────────────────────────────────────────────────────────────────────────
/** One-note actions: the fixed choice of each kind of change (note "a" = NOTE_POOL[0], a title of its own (q ≥ 0.4), slug "s2", card c1), and the person's set-aside. */
export type NoteAct = OpKind | "note.rename" | "rescue.dismiss" | "rescue.recover";
const KINDS: { kind: OpKind; p: [number, number, number]; when: (n: SimNode) => boolean }[] = [
  { kind: "note.derived", p: [0, 0, 0], when: (n) => !rowOf(n.store, NOTE, "a").exists },
  { kind: "note.title", p: [0, 0.9, 0], when: (n) => rowOf(n.store, NOTE, "a").exists },
  { kind: "note.slug", p: [0, 0.9, 0], when: (n) => rowOf(n.store, NOTE, "a").exists },
  { kind: "note.purge", p: [0, 0, 0], when: (n) => rowOf(n.store, NOTE, "a").exists },
  { kind: "note.card", p: [0, 0, 0], when: (n) => rowOf(n.store, NOTE, "a").exists },
  { kind: "note.uncard", p: [0, 0, 0], when: (n) => !!effectiveUnit(n.store, { table: NOTE, row: "a", field: CARD })?.some((c) => !c.deleted) },
];
/**
 * Every interleaving of `ops` changes to one note on `nodes` nodes: make note "a" (only when the node does not hold it alive: a first creation, a derived id made
 * on another node too, or the note made again after a permanent delete), change its title, change its slug (a field the creation does not set), put a card on it
 * and take the card off (a row that belongs to the note: a field of it in the model), delete it for good, and set aside the first write of its rescue list (a
 * person's "不要了"; only while the list is not empty). `kinds` may add "rescue.recover" (the whole list kept as a new note: "存成新筆記"). The checks every settled run is judged by: convergence (and no merge wrote anything of its own), the
 * oracle by generation, no input lost, causality, ended writes held nowhere, a replay in another order.
 */
export function noteHalf(nodes: number, ops: number, kinds: readonly NoteAct[] = [...KINDS.map((k) => k.kind), "rescue.dismiss"], o: { pieces?: boolean; everyStep?: boolean } = {}): Alphabet<NoteAct> {
  return {
    nodes, ops, alikeAtStart: true, pieces: o.pieces,
    ...(o.everyStep ? { stepFailures: checkViewsNow } : {}),
    start: () => { resetUnique(); return new StampedWorld(nodes, FIXED, { drop: 0, duplicate: 0 }); },
    choices: (n) => [
      ...KINDS.filter((k) => kinds.includes(k.kind) && k.when(n)).map((k) => k.kind),
      ...(kinds.includes("note.rename") && rowOf(n.store, NOTE, "a").exists ? ["note.rename" as const] : []),
      ...(["rescue.dismiss", "rescue.recover"] as const).filter((k) => kinds.includes(k) && rescue(n.store, NOTE, "a").length),
    ],
    apply: (w, n, kind) => {
      const a = { table: NOTE, row: "a" };
      if (kind === "rescue.dismiss") w.settleRescue(n, a, rescue(n.store, NOTE, "a").slice(0, 1));
      // "存成新筆記": the whole list into a new note of this node's
      else if (kind === "rescue.recover") w.settleRescue(n, a, rescue(n.store, NOTE, "a"), { table: NOTE, row: `copy-${n.id}-${n.seq}` });
      // a rename: the title and the slug under one stamp (two cells of one local change, which `pieces` may deliver apart)
      else if (kind === "note.rename") w.local(n, kind, (st, sp) => writeField(writeField(st, { ...a, field: "title" }, sp, { value: `${n.id}的改名${sp.seq}` }), { ...a, field: "slug" }, sp, { value: `r-${n.id}-${sp.seq}` }));
      else applyStampedOp(w, n, kind, KINDS.find((k) => k.kind === kind)!.p);
    },
    settle: (w) => { w.settle(); },
    failures: (w) => [...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkCausality(w), ...checkAcrossDeletes(w), ...checkOrderFree(w, FIXED, 1)],
    name: (kind) => kind.replace("note.", ""),
  };
}
