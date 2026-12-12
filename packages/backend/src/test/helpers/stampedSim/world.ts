// A few nodes, each holding a stamped store (spine/stampedMerge), exchanging units over the engine's faulty network
// (distSim/network.ts: drop, duplicate, delay, reorder, partition). In memory; no database. Local changes are stamped the way
// the real thing will be (hlc.ts tick/receive), and what arrives goes through the same gate the merge core has (clock too far ahead = refused).
import { receive, tick } from "../../../hlc.js";
import { type Cell, type Json, type SkewGate, type Stamp, type Unit, DEFAULT_MAX_SKEW_MS, canonical, conflictsOf, genesisName, isGenesis, stampKey } from "../../../spine/stampedMerge/unit.js";
import { type FieldCell, type Store, type UnitAddress, STAR, addressKey, dismiss, effectiveUnit, fieldsOf, mergeStore, parseAddress, putRescueBack, recover, storeText } from "../../../spine/stampedMerge/store.js";
import { MemoryNetwork } from "../distSim/network.js";
import { handedElement, handedParts, withParts } from "./parts.js";
import type { Rng } from "../distSim/rng.js";

type Hlc = ReturnType<typeof tick>;

export type Msg = { from: string; to: string; items: [string, Unit][] };
export type Refused = { at: string; address: UnitAddress; stamp: Stamp; reason: string };
export type SimNode = { id: string; author: string; store: Store; hlc: Hlc; seq: number; skewMs: number; honest: boolean; refused: Refused[]; /** writes whose clock was ahead of this node's: kept, offered again after the clock has moved on */ deferred: Map<string, Cell[]> };
/** One local change, as it was made: what the node had seen of that unit and what it wrote. */
export type Written = {
  node: string; /** the unit already had a conflict (heads with different content) when it was written */ conflictedBefore: boolean; address: UnitAddress; cell: Cell; sawHeads: string[];
  /** the genesis values (by name) the writer held in that unit when it wrote */ sawGenesis: string[]; kind: string;
  /** the life events (`*` dots) of the row the writer held when it wrote: which generation it wrote in, worked out by the checks from the log alone */ heldStar: string[];
};

/**
 * What a node held of a row when it ended a generation of it (a permanent delete) or set aside writes of its rescue, read from its store before the change
 * (never from `saw`, `meta.seen` or `meta.items`): the log the checks judge an ended write by. `held` is `<dot>@<field>`: for a delete, every head of every
 * field of the generation it ended; for a set-aside, the cells the person chose.
 */
export type RowHeld = { table: string; row: string; dot: string; held: Set<string> };

export type WorldOptions = { skewsMs?: number[]; rogue?: number[]; maxSkewMs?: number; drop?: number; duplicate?: number; authors?: string[] };
const START = 1_700_000_000_000;

export class StampedWorld {
  readonly nodes: SimNode[];
  readonly net: MemoryNetwork<Msg>;
  readonly writes: Written[] = [];
  /** Every permanent delete of a row, with what its node held of the row's fields (RowHeld). */
  readonly purges: RowHeld[] = [];
  /** Every set-aside of a row's rescue ("不要了", or the second half of "存成新筆記"), with the cells the person chose (RowHeld). */
  readonly dismissals: RowHeld[] = [];
  /** A merge that left a write in a store that neither the store nor the message held (store.ts header: a merge writes nothing of its own). */
  mergeWriteBacks: string[] = [];
  /** The genesis values each node was given for a unit before any stamp existed (a restored backup, an older copy): by unit, the names of the different values. */
  /** How many times a system write was asked for on a unit that had a conflict (and must have been left undone). */
  systemBlocked = 0;
  readonly genesisSeeds = new Map<string, Set<string>>();
  /** Every message ever sent (before loss and duplication): the replays in other orders start from it. */
  readonly sent: Msg[] = [];
  /**
   * Per node, every cell it has made or been handed, as `<origin>:<seq>|<unit key>` (refused and deferred ones too): what the checks after every step
   * (runner.ts checkViewsNow) ask a node's view to account for. Never read by the merge.
   */
  readonly received = new Map<string, Set<string>>();
  /** Per node, the `parts` (parts.ts `handedParts`) of every cell in `received`: with it, what the node can tell on its own of which writes it holds whole. */
  readonly receivedParts = new Map<string, Set<string>>();
  /** Per write (`<origin>:<seq>`), every element its node wrote (`<dot>|<unit key>`): the truth the checks hold a node's own count of a write against. */
  readonly written = new Map<string, Set<string>>();
  now = START;
  readonly maxSkewMs: number;
  /** Every stamp any node ever ingested or made, per node: causality is checked against it. */
  private maxSeen = new Map<string, Stamp>();
  causalityBreaks: string[] = [];
  /** An event whose unit is not the unit the store shows afterwards: the account of what happened must match the data. */
  eventMismatches: string[] = [];

  constructor(count: number, private readonly rng: Rng, o: WorldOptions = {}) {
    this.maxSkewMs = o.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;
    this.net = new MemoryNetwork<Msg>(rng, { drop: o.drop ?? 0.15, duplicate: o.duplicate ?? 0.1 });
    this.nodes = Array.from({ length: count }, (_, i) => ({
      id: `n${i}`, author: o.authors?.[i] ?? `u${i}`, store: new Map(), hlc: { wall: 0, counter: 0 }, seq: 1,
      skewMs: o.skewsMs?.[i] ?? 0, honest: !o.rogue?.includes(i), refused: [], deferred: new Map(),
    }));
  }
  node(id: string): SimNode { return this.nodes.find((n) => n.id === id)!; }
  get honest(): SimNode[] { return this.nodes.filter((n) => n.honest); }
  physical(n: SimNode): number { return this.now + n.skewMs; }
  gate(n: SimNode): SkewGate { return { nowWall: this.physical(n), maxSkewMs: this.maxSkewMs }; }

  /** The next stamp of a node: after everything it has seen (hlc.ts tick on top of what ingest received). */
  stamp(n: SimNode): Stamp {
    n.hlc = tick(n.hlc, this.physical(n));
    return { origin: n.id, seq: n.seq++, wall: n.hlc.wall, counter: n.hlc.counter, author: n.author, device: null };
  }

  /** Run a local change on a node: `change` gets the store and a stamp, returns the new store; every unit that differs is sent to the others. */
  local(n: SimNode, kind: string, change: (store: Store, stamp: Stamp) => Store): void {
    const before = n.store;
    const stamp = this.stamp(n);
    this.checkCausal(n, stamp);
    const after = withParts(change(before, stamp), stamp);
    if (after === before) { n.seq--; return; }
    const items: [string, Unit][] = [];
    for (const [key, unit] of after) {
      if (canonical(before.get(key)) === canonical(unit)) continue;
      items.push([key, unit]);
      const address = parseAddress(key);
      const mine = unit.find((c) => c.stamp.origin === n.id && c.stamp.seq === stamp.seq);
      const held = effectiveUnit(before, address) ?? [];
      const heldStar = (before.get(addressKey({ ...address, field: STAR })) ?? []).map((c) => `${c.stamp.origin}:${c.stamp.seq}`);
      if (mine) this.writes.push({ node: n.id, conflictedBefore: conflictsOf(held).length > 0, address, cell: mine, sawHeads: held.filter((c) => !isGenesis(c)).map((c) => `${c.stamp.origin}:${c.stamp.seq}`), sawGenesis: held.filter(isGenesis).map(genesisName), kind, heldStar });
      if (mine && address.field === STAR && mine.deleted) this.noteDeleteHeld(before, address, mine);
    }
    n.store = after;
    const own: [string, Unit][] = items.map(([key, unit]) => [key, unit.filter((c) => c.stamp.origin === n.id && c.stamp.seq === stamp.seq)]);
    this.written.set(stampKey(stamp), new Set(own.flatMap(([key, unit]) => unit.map((c) => handedElement(key, c)))));
    this.noteReceived(n, own);
    this.noteSeen(n, stamp);
    for (const peer of this.nodes) if (peer !== n) { const msg = { from: n.id, to: peer.id, items }; this.sent.push(msg); this.net.send(msg); }
  }

  private noteDeleteHeld(before: Store, address: UnitAddress, mine: Cell): void {
    const { table, row } = address, held = new Set<string>();
    for (const field of fieldsOf(before, table, row)) for (const c of effectiveUnit(before, { table, row, field }) ?? []) held.add(`${c.stamp.origin}:${c.stamp.seq}@${field}`);
    this.purges.push({ table, row, dot: `${mine.stamp.origin}:${mine.stamp.seq}`, held });
  }

  /**
   * A person acts on writes of a row's rescue: sets them aside, or (`to` given) keeps them as the new row `to` and sets them aside (store.ts `dismiss`, `recover`).
   * The choice is logged (`dismissals`) before the change, for the checks.
   */
  settleRescue(n: SimNode, a: { table: string; row: string }, chosen: readonly FieldCell[], to?: { table: string; row: string }): void {
    const seqBefore = n.seq;
    this.local(n, to ? "rescue.recover" : "rescue.dismiss", (st, sp) => (to ? recover(st, a, sp, chosen, to) : dismiss(st, a, sp, chosen)));
    if (n.seq !== seqBefore) this.dismissals.push({ ...a, dot: `${n.id}:${seqBefore}`, held: new Set(chosen.map((x) => `${x.cell.stamp.origin}:${x.cell.stamp.seq}@${x.field}`)) });
  }

  /** A person puts writes of a row's rescue back on the row itself (store.ts `putRescueBack`: 「放回那天的日記」), with `values` as the person's write gives them. The
   *  writes leave the list as a set-aside does, so they are logged in `dismissals` too, for the checks. */
  putBackRescue(n: SimNode, a: { table: string; row: string }, chosen: readonly FieldCell[], values: Record<string, Json>): void {
    const seqBefore = n.seq;
    this.local(n, "rescue.putRescueBack", (st, sp) => putRescueBack(st, a, sp, chosen, values));
    if (n.seq !== seqBefore) this.dismissals.push({ ...a, dot: `${n.id}:${seqBefore}`, held: new Set(chosen.map((x) => `${x.cell.stamp.origin}:${x.cell.stamp.seq}@${x.field}`)) });
  }

  /** A value this node has had since before stamps (not a write: nothing is sent, every node is assumed to hold its own copy). */
  seedGenesis(n: SimNode, address: UnitAddress, value: Json): void {
    const key = addressKey(address);
    if (n.store.has(key)) return;
    const genesis = { origin: "genesis", seq: 0, wall: 0, counter: 0, author: null, device: null };
    const cell: Cell = { stamp: genesis, saw: {}, deleted: false, value };
    // the row was there before stamps too: its creation is a genesis value of `*`, the same on every node (the first generation, alive)
    const starKey = addressKey({ ...address, field: STAR });
    const made: Cell = { stamp: genesis, saw: {}, deleted: false, value: {} };
    n.store = new Map(n.store).set(key, [cell]).set(starKey, [...(n.store.get(starKey) ?? []).filter((c) => !isGenesis(c)), made]);
    this.genesisSeeds.set(key, (this.genesisSeeds.get(key) ?? new Set()).add(genesisName(cell)));
    this.sent.push({ from: n.id, to: "*", items: [[key, [cell]], [starKey, [made]]] }); // never sent to anyone, but the replays in other orders must start from what each node was given
  }

  private checkCausal(n: SimNode, stamp: Stamp): void {
    const seen = this.maxSeen.get(n.id);
    if (seen && (stamp.wall - seen.wall || stamp.counter - seen.counter) <= 0) this.causalityBreaks.push(`${n.id} stamped ${stamp.wall}/${stamp.counter} not after ${seen.wall}/${seen.counter}`);
  }
  private noteSeen(n: SimNode, s: Pick<Stamp, "wall" | "counter" | "origin" | "seq">): void {
    const cur = this.maxSeen.get(n.id);
    if (!cur || s.wall > cur.wall || (s.wall === cur.wall && s.counter > cur.counter)) this.maxSeen.set(n.id, s as Stamp);
  }

  private noteReceived(n: SimNode, items: readonly (readonly [string, Unit])[]): void {
    const got = this.received.get(n.id) ?? new Set<string>(), parts = this.receivedParts.get(n.id) ?? new Set<string>();
    for (const [key, unit] of items) for (const c of unit) { got.add(handedElement(key, c)); const p = handedParts(c); if (p) parts.add(p); }
    this.received.set(n.id, got);
    this.receivedParts.set(n.id, parts);
  }

  /** A message arrives. What the merge refuses for good is listed; what is ahead of this node's clock is kept to be offered again. Nothing is simply gone. */
  ingest(n: SimNode, items: readonly [string, Unit][]): void {
    this.noteReceived(n, items);
    const r = mergeStore(n.store, new Map(items), this.gate(n));
    const name = (key: string, c: Cell) => `${key}\u0002${isGenesis(c) ? genesisName(c) : `${c.stamp.origin}:${c.stamp.seq}`}`;
    const known = new Set([...n.store, ...items].flatMap(([key, unit]) => unit.map((c) => name(key, c))));
    for (const [key, unit] of r.store) for (const c of unit) if (!known.has(name(key, c))) this.mergeWriteBacks.push(`${n.id}: a merge left ${c.stamp.origin} #${c.stamp.seq} in a ${parseAddress(key).field === STAR ? "row" : "field"} of ${parseAddress(key).table}, which neither side held`);
    n.store = r.store;
    for (const x of r.rejected) n.refused.push({ at: n.id, address: x.address, stamp: items.find(([k]) => k === addressKey(x.address))![1][0]!.stamp, reason: x.reason });
    for (const d of r.deferred) { const k = addressKey(d.address); n.deferred.set(k, [...(n.deferred.get(k) ?? []).filter((c) => !d.cells.some((x) => x.stamp.origin === c.stamp.origin && x.stamp.seq === c.stamp.seq)), ...d.cells]); }
    for (const e of r.events) if (canonical(e.result.unit) !== canonical(effectiveUnit(r.store, e.address))) this.eventMismatches.push(`${n.id}: the event of a ${e.address.field === "*" ? "row" : "field"} in ${e.address.table} shows another unit than the store`);
    const skipped = new Set([...r.rejected.map((x) => addressKey(x.address))]);
    for (const [key, unit] of items) {
      if (skipped.has(key)) continue;
      for (const c of unit) {
        if (n.deferred.get(key)?.some((d) => d.stamp.origin === c.stamp.origin && d.stamp.seq === c.stamp.seq)) continue;
        n.hlc = receive(n.hlc, { wall: c.stamp.wall, counter: c.stamp.counter }, this.physical(n)); this.noteSeen(n, c.stamp);
      }
    }
  }

  /** Offer every deferred write again (after the clock has moved): those that are now within the limit go in, the rest stay. */
  retryDeferred(): void {
    for (const n of this.nodes) {
      const pending = [...n.deferred];
      n.deferred = new Map();
      if (pending.length) this.ingest(n, pending.map(([k, cells]) => [k, cells] as [string, Unit]));
    }
  }

  deliver(count: number): void {
    for (let i = 0; i < count; i++) {
      const msg = this.net.take();
      if (!msg) return;
      this.ingest(this.node(msg.to), msg.items);
    }
  }

  /** The network is healed and every node tells every other everything it holds, until nothing changes: the retransmission after losses. */
  settle(catchUpMs = 0): number {
    this.net.healAll();
    this.net.faults = { drop: 0, duplicate: 0 };
    while (this.net.pending) this.deliver(this.net.pending);
    if (catchUpMs) { this.now += catchUpMs; this.retryDeferred(); }
    for (let round = 1; round <= 6; round++) {
      const before = this.nodes.map((n) => storeText(n.store)).join("\u0002");
      for (const a of this.nodes) for (const b of this.nodes) if (a !== b) this.ingest(b, [...a.store]);
      if (this.nodes.map((n) => storeText(n.store)).join("\u0002") === before) return round;
    }
    return 6;
  }

  /**
   * A copy that changes on its own from here (the exhaustive run branches from it instead of replaying every prefix). Every array, map, set and plain object
   * the world or a node or the network keeps is copied one level down (stores and cells are never changed in place, only replaced); the rng is shared, so
   * fork only a world whose rng keeps no state.
   */
  fork(): this {
    const one = <T extends object>(x: T): T => {
      const c = Object.create(Object.getPrototypeOf(x)) as Record<string, unknown>;
      for (const [k, v] of Object.entries(x)) {
        c[k] = Array.isArray(v) ? [...v] : v instanceof Map ? new Map([...v].map(([a, b]) => [a, b instanceof Set ? new Set(b) : b])) : v instanceof Set ? new Set(v)
          : v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype ? { ...v } : v;
      }
      return c as T;
    };
    const c = one(this) as this & { nodes: SimNode[]; net: MemoryNetwork<Msg> };
    c.nodes = this.nodes.map(one);
    c.net = one(this.net);
    return c;
  }

  /** The unit as a node sees it (own and following `*`). */
  unit(n: SimNode, a: UnitAddress): Unit | undefined { return effectiveUnit(n.store, a); }
  tick(ms: number): void { this.now += ms; }
}
export type { Json };
