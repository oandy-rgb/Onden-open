// Checks the pure simulator (helpers/stampedSim/) did not have, found by planting known bugs (stampedMergePlanted.test.ts): each one
// is a README sentence that no existing check enforced, stated in plain words. They run over the same worlds as the existing checks.
//
//   checkArrivals     every write that arrives is, right after that arrival, taken (a head, or seen by a head), ended by a delete that had
//                     seen it, refused, or set aside to be offered again; and only a write whose own clock is too far ahead is set aside.
//                     README "這個設計成立的前提": 「被延後的寫入要再送一次，而且不可把『我已有某來源到第幾號』記過它。一個單位裡只有超前的那一筆延後，其他的照收。」
//                     Why the existing checks miss it: the simulator's settle step has every node send everything it holds to every other node,
//                     so a write that one arrival silently dropped usually comes back by another road (no node keeps a "have up to N" mark that would stop it):
//                     planted, the existing checks first saw "a deferred write counted as received" on the 32nd of 200 seeds, this one on the first.
//   checkBodyNoBase   a body written on both sides with no base known keeps every text: the newest in the body, every other one offered back whole.
//                     README table: 「body.ts | 內文兩邊都改過：呼叫既有的 mergeBody（注入），找不到基底就兩份都留」.
//                     Why the existing check misses it: checkRules' 4.12 always passes the base (BASE_BODY), so the no-base road never runs.
//   checkMalformedRefused  a malformed write (README: 「同一個 (origin, seq) 內容不同、格式不合：拒絕，不是衝突，不改變任何東西」) is refused and changes nothing, also on a node
//                     that does not hold that unit yet. The simulator never sends a malformed write, so no existing check could see mutant 909.
//   checkMoveFixes    rule 4.10 「搬動造成迴圈：較晚的那一筆不生效」: a move is undone only while it is part of a loop. Replayed fix by fix, each fixed note is on a loop
//                     of the parents as they stand at that fix. The existing check sees only "no loop left" (mutant 388 undoes a move that leads INTO a loop). The simulator rarely makes that case
//                     (a planted 388 was caught after 2 to more than 30 seeds), so it is also checked on a fixed case (moveFixBreaks).
//   checkAcrossDeletes  permanent deletes by generation (store.ts header), judged from the log (what each delete and each set-aside held, and which life events
//                     each writer held), never from `saw` or `gen`: a write its generation's delete held, or a person set aside, is ended and held nowhere; every
//                     other write is held. The rule itself (stampedSim/runner.ts endedByDelete) is the one checkNoLoss and the oracle use too; this check adds the
//                     other way (an ended write that is a head, or rescued, again).
//   genesisNamingBreaks    the README's naming of a value from before stamps (「字串＝s:＋原文，其他＝j:＋canonical JSON」, sha-256): two different values never share
//                     a name, and the name is the one migration 205 makes. Deterministic.
//   bodyThreeTextsBreaks   three different texts and a repeated one, no base: every different text is kept once, the shown one is not offered again. Deterministic;
//                     the simulator rarely makes three heads of one body.
import { mergeBody } from "../../../services/eventLog/bodyMergeMoves.js";
import { sha256Hex } from "../../../utils.js";
import { resolveBody } from "../../../spine/stampedMerge/body.js";
import { resolveMoveCycles } from "../../../spine/stampedMerge/rules/moveCycle.js";
import { type Cell, type Json, type Unit, canonical, covers, deferReason, genesisName, isGenesis, stampKey } from "../../../spine/stampedMerge/unit.js";
import { type Store, STAR, addressKey, effectiveUnit, endedIn, mergeStore, parseAddress, rowKeys, storeText } from "../../../spine/stampedMerge/store.js";
import { makeRng, type Rng } from "../distSim/rng.js";
import { StampedWorld, type SimNode } from "../stampedSim/world.js";
import { NOTE, applyStampedOp, linksOf, resetUnique, type Step } from "../stampedSim/domain.js";
import { endedByDelete, keptAt, type RunOptions } from "../stampedSim/runner.js";

const nameOf = (c: Unit[number]) => (isGenesis(c) ? genesisName(c) : stampKey(c.stamp));

/** The simulator's world, unchanged, with every arrival accounted for as it happens (what each permanent delete and each re-creation held is in StampedWorld itself). */
class AccountedWorld extends StampedWorld {
  readonly arrivalBreaks: string[] = [];
  override ingest(n: SimNode, items: readonly [string, Unit][]): void {
    const gate = this.gate(n), refusedBefore = n.refused.length;
    super.ingest(n, items);
    const refused = new Set(n.refused.slice(refusedBefore).map((r) => addressKey(r.address)));
    for (const [key, unit] of items) {
      if (refused.has(key)) continue;
      const address = parseAddress(key);
      const heads = keptAt(n.store, address) as Unit;
      const waiting = new Set((n.deferred.get(key) ?? []).map(nameOf));
      for (const c of unit) {
        const where = `${n.id}: a ${address.field === STAR ? "row" : "field"} write of ${address.table} from ${c.stamp.origin} #${c.stamp.seq}`;
        if (waiting.has(nameOf(c))) { if (deferReason(c, gate) === null) this.arrivalBreaks.push(`${where} was set aside although its clock is within the limit`); continue; }
        const kept = heads.some((h) => nameOf(h) === nameOf(c) || covers(h, c));
        const endedByDelete = endedIn(n.store, address, c);
        if (!kept && !endedByDelete) this.arrivalBreaks.push(`${where} arrived and is neither taken, nor refused, nor set aside to be offered again`);
      }
    }
  }
}

/** helpers/stampedSim/runner.ts `runStampedSim`, the same lines, on an AccountedWorld. */
export function runAccounted(seed: number, steps: readonly Step[], o: RunOptions): AccountedWorld {
  resetUnique();
  const w = new AccountedWorld(o.nodes, makeRng(seed ^ 0x9e3779b9), o);
  for (const s of steps) {
    if (s.t === "op") applyStampedOp(w, w.nodes[s.node % w.nodes.length]!, s.kind, s.p);
    else if (s.t === "deliver") w.deliver(s.n);
    else if (s.t === "tick") w.tick(s.ms);
    else { const a = w.nodes[s.a % w.nodes.length]!, b = w.nodes[s.b % w.nodes.length]!; if (a !== b) { w.ingest(b, [...a.store]); w.ingest(a, [...b.store]); } }
  }
  w.settle(o.catchUpMs ?? 0);
  return w;
}

/** Every arrival accounted for (see the file header). Only the honest nodes' arrivals count: the fast node's own store is not the promise. */
export function checkArrivals(w: StampedWorld): string[] {
  if (!(w instanceof AccountedWorld)) throw new Error("checkArrivals needs a world made by runAccounted");
  const honest = new Set(w.honest.map((n) => n.id));
  return w.arrivalBreaks.filter((b) => honest.has(b.split(":")[0]!)).map((b) => `(3) ${b}`);
}

/** A body on both sides with no base: every line any head wrote is in the body shown or in a copy offered back (see the file header). */
export function checkBodyNoBase(w: StampedWorld): string[] {
  const out: string[] = [];
  const s = w.honest[0]?.store;
  if (!s) return out;
  for (const { row } of rowKeys(s, NOTE)) {
    const u = effectiveUnit(s, { table: NOTE, row, field: "body" });
    if (!u || u.length < 2) continue;
    const res = resolveBody(u, null, mergeBody);
    const kept = [res.text, ...("offered" in res ? res.offered.map((c) => String(c.value)) : [])].join("\n");
    for (const c of u) if (!c.deleted) for (const line of String(c.value).split("\n")) if (/加的句子|改寫/.test(line) && !kept.includes(line)) out.push("(3) 4.12 without a base: a line one writer wrote is neither in the body nor in a copy offered back");
    out.push(...offeredOnce(res));
  }
  return out;
}

/** 「內容相同不算衝突」: what is offered back is never the text shown, and no text is offered twice. */
function offeredOnce(res: ReturnType<typeof resolveBody>): string[] {
  if (!("offered" in res)) return [];
  const texts = res.offered.map((c) => String(c.value));
  return texts.some((t) => t === res.text) || new Set(texts).size !== texts.length ? ["(3) 4.12: the same text is offered back twice, or the text shown is offered back again"] : [];
}

const T = 1_700_000_000_000;
const bodyCell = (origin: string, seq: number, value: string): Cell => ({ stamp: { origin, seq, wall: T + seq * 10 + origin.length, counter: 0, author: origin, device: null }, saw: {}, deleted: false, value });
/** Three nodes wrote the body without seeing each other, two of them the same text; no base. */
export function bodyThreeTextsBreaks(resolve: typeof resolveBody = resolveBody): string[] {
  const u = [bodyCell("n3", 3, "丙的內文\n"), bodyCell("n2", 2, "乙的內文\n"), bodyCell("n1", 1, "甲的內文\n"), bodyCell("n4", 1, "乙的內文\n")];
  const res = resolve(u, null, mergeBody);
  const kept = [res.text, ...("offered" in res ? res.offered.map((c) => String(c.value)) : [])];
  return [...["甲的內文\n", "乙的內文\n", "丙的內文\n"].filter((t) => !kept.includes(t)).map(() => "(3) 4.12 without a base, three texts: one of them is neither shown nor offered back"), ...offeredOnce(res)];
}

/** The README's name of a value from before stamps, and two different values never share one. `name` is unit.ts genesisName unless a test passes a copy. */
export function genesisNamingBreaks(name: (c: Cell) => string = genesisName): string[] {
  const out: string[] = [];
  const g = (value: Json): Cell => ({ stamp: { origin: "genesis", seq: 0, wall: 0, counter: 0, author: null, device: null }, saw: {}, deleted: false, value });
  const values: Json[] = ["a", "b", "1", 1, "null", null, "{}", {}, { a: 1 }, true, "true", ""];
  for (const v of values) {
    const want = `genesis:${sha256Hex(typeof v === "string" ? `s:${v}` : `j:${canonical(v)}`)}`;
    if (name(g(v)) !== want) out.push(`(1) the value ${typeof v} ${JSON.stringify(v)} from before stamps is not named the way migration 205 names it`);
  }
  const names = [...values.map((v) => name(g(v))), name({ ...g(null), deleted: true })];
  if (new Set(names).size !== names.length) out.push("(1) two different values from before stamps share one name: one of them would be lost as a head");
  return out;
}

/** A malformed copy of a write that was sent is refused and changes nothing, on a node that holds the unit and on one that holds nothing (see the file header). */
export function checkMalformedRefused(w: StampedWorld, rng: Rng, trials = 8): string[] {
  const out: string[] = [];
  const sent = w.sent.flatMap((m) => m.items).filter(([, u]) => u.some((c) => !isGenesis(c)));
  const node = w.honest[0];
  if (!node || !sent.length) return out;
  const breakers: ((c: Cell) => Cell)[] = [
    (c) => ({ ...c, stamp: { ...c.stamp, seq: -1 } }),
    (c) => ({ ...c, deleted: true, value: "still a value" }),
    (c) => ({ ...c, saw: { ...c.saw, [c.stamp.origin]: c.stamp.seq } }),
    (c) => ({ ...c, stamp: { ...c.stamp, wall: 1.5 } }),
  ];
  for (let i = 0; i < trials; i++) {
    const [key, unit] = sent[rng.int(sent.length)]!;
    const k = unit.findIndex((c) => !isGenesis(c));
    const bad: Unit = unit.map((c, j) => (j === k ? breakers[i % breakers.length]!(c) : c));
    for (const local of [new Map<string, Unit>(), node.store]) {
      const r = mergeStore(local, new Map([[key, bad]]));
      if (!r.rejected.some((x) => addressKey(x.address) === key)) out.push(`(5) a malformed write of ${parseAddress(key).table} was not refused (${local.size ? "on a node that holds it" : "on a node that holds nothing"})`);
      if (canonical(r.store.get(key)) !== canonical(local.get(key)) || (local.size && storeText(r.store) !== storeText(local))) out.push(`(5) a refused write of ${parseAddress(key).table} changed what the node holds`);
    }
  }
  return out;
}

/** Rule 4.10, replayed fix by fix: each move undone is, at that moment, part of a loop (see the file header). */
export function checkMoveFixes(w: StampedWorld): string[] {
  const s = w.honest[0]?.store;
  return s ? moveFixBreaks(linksOf(s)) : [];
}
/** The same over given parent links (a fixed case: the simulator rarely makes a move that leads into a loop AND is the latest). */
export function moveFixBreaks(links: Parameters<typeof resolveMoveCycles>[0]): string[] {
  const r = resolveMoveCycles(links);
  const parents = new Map(links.map((l) => [l.note, l.parent]));
  const onLoop = (n: string) => { const seen = new Set<string>(); for (let x = parents.get(n); x; x = parents.get(x)) { if (x === n) return true; if (seen.has(x)) return false; seen.add(x); } return false; };
  const out: string[] = [];
  for (const f of r.fixes) { if (!onLoop(f.note)) out.push("(6) 4.10: a move that is not part of a loop was undone"); parents.set(f.note, f.parent); }
  return out;
}

/**
 * Permanent deletes, both ways, by generation: a write its generation's delete held (or a later write of its field and generation that had seen it), or one a
 * person set aside, is ended and held nowhere; every other write is held, as a head, a rescued or a pending write, or seen by one. "Held" and "seen" are the log
 * (what each node held when it wrote, as checkAgainstOracle builds it), never `saw` or `gen`. The rule is stampedSim/runner.ts endedByDelete, shared with checkNoLoss
 * and checkAgainstOracle.
 */
export function checkAcrossDeletes(w: StampedWorld): string[] {
  const ref = w.honest[0];
  if (!ref) return [];
  const honest = new Set(w.honest.map((n) => n.id));
  const parents = new Map<string, string[]>();
  for (const x of w.writes) parents.set(`${stampKey(x.cell.stamp)}@${addressKey(x.address)}`, x.sawHeads);
  const closure = (dots: Iterable<string>, a: string): Set<string> => {
    const out = new Set<string>(), todo = [...dots];
    while (todo.length) { const d = todo.pop()!; if (out.has(d)) continue; out.add(d); todo.push(...(parents.get(`${d}@${a}`) ?? [])); }
    return out;
  };
  const waiting = new Set(w.nodes.flatMap((n) => [...n.refused.map((r) => `${stampKey(r.stamp)}|${addressKey(r.address)}`), ...[...n.deferred].flatMap(([k, cells]) => cells.map((c) => `${stampKey(c.stamp)}|${k}`))]));
  const out: string[] = [];
  for (const x of w.writes) {
    if (!honest.has(x.node) || x.address.field === STAR) continue;
    const a = addressKey(x.address), dot = stampKey(x.cell.stamp);
    const held = keptAt(ref.store, x.address).map((c) => stampKey(c.stamp));
    const ended = endedByDelete(w, x.address, dot, closure);
    if (!ended && !closure(held, a).has(dot) && !waiting.has(`${dot}|${a}`)) out.push(`(3) ${x.kind} by ${x.node} #${x.cell.stamp.seq} is lost: not held, not seen by a later write, and not ended by its generation's delete or a person`);
    // and the other way: an ended write that is held again
    if (ended && held.includes(dot)) out.push(`(3) ${x.kind} by ${x.node} #${x.cell.stamp.seq} is held again although its generation's delete held it or a person set it aside`);
  }
  return out;
}
