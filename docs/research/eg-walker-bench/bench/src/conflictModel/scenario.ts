// 隨機情境、執行與性質檢查（conflictModel.test.ts 用）。
// 情境是一串「步驟」，每步的參數是 0–1 的比例（落在哪一行、行內哪裡），所以刪掉前面的步驟後面的仍然有效——縮小（shrink）靠這個。
import type { PatchOp } from "../types.js";
import { makeRng, type Rng } from "../prng.js";
import { Node, stateKey, type Change, type Variant } from "./model.js";

export type StepKind = "ins" | "del" | "move" | "split" | "join" | "fork" | "editConflict" | "resolve" | "sync" | "syncPart";
export interface Step { k: StepKind; n: number; m: number; f: [number, number, number]; s: string; r: number }
export interface Scenario { nodes: number; skews: number[]; base: string; steps: Step[] }
export type Prop = "P1" | "P2" | "P3" | "P4" | "P5" | "例外";
export interface Failure { prop: Prop; msg: string }

const LETTERS = "abcdefghijk字";
const word = (rng: Rng, n = 1 + rng.int(4)): string => Array.from({ length: n }, () => rng.pick([...LETTERS])).join("");

const WEIGHTS: Array<[StepKind, number]> = [
  ["ins", 4], ["del", 2], ["move", 1], ["split", 1], ["join", 1], ["fork", 3],
  ["editConflict", 3], ["resolve", 3], ["sync", 2], ["syncPart", 3],
];
const TOTAL_W = WEIGHTS.reduce((s, [, w]) => s + w, 0);

export function genScenario(seed: number): Scenario {
  const rng = makeRng(seed);
  const nodes = 2 + rng.int(3);
  const skews = Array.from({ length: nodes }, () => rng.int(7) - 3);
  const base = Array.from({ length: 2 + rng.int(4) }, () => word(rng, 2 + rng.int(3))).join("\n");
  const steps: Step[] = [];
  const count = 8 + rng.int(18);
  for (let i = 0; i < count; i++) {
    let x = rng.next() * TOTAL_W, k: StepKind = "ins";
    for (const [kk, w] of WEIGHTS) { if (x < w) { k = kk; break; } x -= w; }
    const n = rng.int(nodes);
    let m = rng.int(nodes - 1);
    if (m >= n) m++;
    steps.push({ k, n, m, f: [rng.next(), rng.next(), rng.next()], s: word(rng), r: rng.int(2 ** 31) });
  }
  return { nodes, skews, base, steps };
}

// ---- 以目前內文產生單位操作 ----

interface Line { start: number; len: number }
function lines(t: string): Line[] {
  const out: Line[] = [];
  let s = 0;
  for (let i = 0; i <= t.length; i++) if (i === t.length || t[i] === "\n") { out.push({ start: s, len: i - s }); s = i + 1; }
  return out;
}
const insOps = (pos: number, s: string): PatchOp[] => [...s].map((ch, i) => [pos + i, 0, ch]);
const delOps = (pos: number, n: number): PatchOp[] => Array.from({ length: n }, () => [pos, 1, ""]);
const pickLine = (t: string, f: number): Line => { const ls = lines(t); return ls[Math.min(ls.length - 1, Math.floor(f * ls.length))]!; };

/** 一般編輯（ins/del/move/split/join）的單位操作；不適用時回傳 null。 */
function editOps(k: StepKind, t: string, f: [number, number, number], s: string): PatchOp[] | null {
  const ls = lines(t);
  const L = pickLine(t, f[0]);
  switch (k) {
    case "ins": return insOps(L.start + Math.floor(f[1] * (L.len + 1)), s);
    case "del": {
      if (L.len === 0) return null;
      const at = Math.floor(f[1] * L.len);
      return delOps(L.start + at, 1 + Math.floor(f[2] * Math.min(3, L.len - at)));
    }
    case "split": return insOps(L.start + Math.floor(f[1] * (L.len + 1)), "\n");
    case "join": {
      const i = Math.min(ls.length - 2, Math.floor(f[0] * (ls.length - 1)));
      if (i < 0) return null;
      return delOps(ls[i]!.start + ls[i]!.len, 1);
    }
    case "move": {
      // 搬段落＝刪掉整行（連同它的換行）再插到別的行首（提案第 8 節）
      if (ls.length < 2) return null;
      const i = Math.min(ls.length - 1, Math.floor(f[0] * ls.length));
      const li = ls[i]!;
      const content = t.slice(li.start, li.start + li.len);
      const delStart = i === ls.length - 1 ? li.start - 1 : li.start;
      const ops = delOps(delStart, li.len + 1);
      const rest = t.slice(0, delStart) + t.slice(delStart + li.len + 1);
      const rl = lines(rest);
      const j = Math.min(rl.length - 1, Math.floor(f[1] * rl.length));
      return ops.concat(insOps(rl[j]!.start, content + "\n"));
    }
    default: return null;
  }
}

/** 找某筆修改插入的、目前還看得到的字所在的行。 */
function lineOfChangeChars(node: Node, changeId: string): Line | null {
  const d = node.derive();
  const idx = d.visibleBy.indexOf(changeId);
  if (idx < 0) return null;
  const t = d.state.text;
  for (const L of lines(t)) if (idx >= L.start && idx <= L.start + L.len) return L;
  return null;
}

// ---- 執行 ----

export interface RunResult {
  failures: Failure[];
  stats: Stats;
}
/** 覆蓋率：每種操作實際做了幾次（不適用而跳過的不算），證明隨機情境真的走到這些情形。 */
export interface Stats {
  changes: number; conflictsSeen: number; reverts: number; partialChecks: number;
  done: Partial<Record<StepKind, number>>;
  /** 某台已有未解決衝突時，又多出一個新衝突 */
  newWhileOpen: number;
  /** 同步只送了一部分就停（中間狀態） */
  partialStops: number;
}

class PropErr extends Error { constructor(readonly prop: Prop, msg: string) { super(msg); } }

export function runScenario(sc: Scenario, variant: Variant, opts: { p2Orders?: number } = {}): RunResult {
  const failures: Failure[] = [];
  const seenProp = new Set<Prop>();
  const fail = (prop: Prop, msg: string) => { if (!seenProp.has(prop)) { seenProp.add(prop); failures.push({ prop, msg }); } };
  const stats: Stats = { changes: 0, conflictsSeen: 0, reverts: 0, partialChecks: 0, done: {}, newWhileOpen: 0, partialStops: 0 };
  const did = (k: StepKind) => { stats.done[k] = (stats.done[k] ?? 0) + 1; };
  const openBy = new Map<string, Set<string>>();
  /** 作者剛做完這筆修改時看到的內文（P3 的標準答案） */
  const truth = new Map<string, string>();
  const conflictIds = new Set<string>();
  try {
    const nodes = Array.from({ length: sc.nodes }, (_, i) => new Node(`n${i}`, variant, sc.skews[i]!));
    const local = (node: Node, kind: Change["kind"], ops: PatchOp[], extra: Partial<Change> = {}) => {
      const c = node.local(kind, ops, extra);
      truth.set(c.id, node.checkout(new Set([...node.ancestors(c.id), c.id])));
      return c;
    };
    const deliver = (from: Node, to: Node, rng: Rng, limit = Infinity) => {
      let missing = from.order.filter((c) => !to.has(c.id));
      let sent = 0;
      while (missing.length > 0 && sent < limit) {
        const ready = missing.filter((c) => to.ready(c));
        if (ready.length === 0) throw new Error("送達時找不到合乎因果的下一筆");
        const batch = Math.min(1 + rng.int(3), ready.length, limit - sent);
        for (let i = 0; i < batch; i++) {
          const c = ready.splice(rng.int(ready.length), 1)[0]!;
          to.add(c);
          sent++;
        }
        to.settle(); // R6：每批收完立刻檢查、補反向修改
        missing = missing.filter((c) => !to.has(c.id));
      }
    };
    const checkP1 = () => {
      // 手上修改集合相同的節點，三樣東西必須逐字相同（也涵蓋只同步一部分的中間狀態）
      const bySig = new Map<string, Node>();
      for (const nd of nodes) {
        const sig = nd.signature();
        const other = bySig.get(sig);
        if (!other) { bySig.set(sig, nd); continue; }
        stats.partialChecks++;
        const a = stateKey(other.derive().state), b = stateKey(nd.derive().state);
        if (a !== b) fail("P1", `${other.agent} 與 ${nd.agent} 修改集合相同，狀態不同：\n  ${a}\n  ${b}`);
      }
      for (const nd of nodes) {
        const now = new Set(nd.derive().state.conflicts.map((c) => c.id));
        const before = openBy.get(nd.agent) ?? new Set<string>();
        if (before.size > 0 && [...now].some((id) => !before.has(id)) && [...before].some((id) => now.has(id))) stats.newWhileOpen++;
        openBy.set(nd.agent, now);
        for (const id of now) conflictIds.add(id);
      }
    };

    // 起點：n0 寫入基底，全部同步
    const rng0 = makeRng(sc.steps.length * 7919 + sc.nodes);
    local(nodes[0]!, "user", insOps(0, sc.base));
    for (let i = 1; i < sc.nodes; i++) deliver(nodes[0]!, nodes[i]!, rng0);

    sc.steps.forEach((st, si) => {
      for (const nd of nodes) nd.clock = 2 * (si + 1);
      const rng = makeRng(st.r);
      const a = nodes[st.n]!, b = nodes[st.m]!;
      const t = a.derive().state.text;
      switch (st.k) {
        case "ins": case "del": case "move": case "split": case "join": {
          const ops = editOps(st.k, t, st.f, st.s);
          if (ops) { local(a, "user", ops); did(st.k); }
          break;
        }
        case "fork": {
          // 兩邊同改一段：各自在自己內文的「同一個比例位置」那一行打字，中間不同步
          const opsA = editOps("ins", t, st.f, st.s);
          const tb = b.derive().state.text;
          const opsB = editOps("ins", tb, [st.f[0], st.f[2], st.f[1]], st.s.toUpperCase());
          if (opsA) local(a, "user", opsA);
          if (opsB) local(b, "user", opsB);
          if (opsA && opsB) did("fork");
          break;
        }
        case "editConflict": {
          // 對衝突中的段落再改
          const cs = a.derive().state.conflicts;
          if (cs.length === 0) break;
          const c = cs[Math.floor(st.f[0] * cs.length)]!;
          const L = lineOfChangeChars(a, c.winner) ?? pickLine(t, st.f[1]);
          local(a, "user", insOps(L.start + Math.floor(st.f[2] * (L.len + 1)), st.s));
          did("editConflict");
          break;
        }
        case "resolve": {
          const cs = a.derive().state.conflicts;
          if (cs.length === 0) break;
          const chosen = st.f[0] < 0.5 ? cs : [cs[Math.floor(st.f[1] * cs.length)]!];
          const c = chosen[0]!;
          const L = lineOfChangeChars(a, c.winner) ?? pickLine(t, st.f[1]);
          let ops: PatchOp[] = [];
          if (st.f[2] < 0.34) ops = []; // 保留目前內文
          else if (st.f[2] < 0.67) ops = delOps(L.start, L.len).concat(insOps(L.start, st.s)); // 整行重寫
          else {
            // 把輸方加的字打回來
            const lost = a.changes.get(c.loser)!.ops.filter((o) => o[1] === 0).map((o) => o[2]).join("").replace(/\n/g, "");
            ops = insOps(L.start, lost);
          }
          local(a, "resolve", ops, { resolves: chosen.map((x) => x.id) });
          did("resolve");
          break;
        }
        case "sync": deliver(a, b, rng); did("sync"); break;
        case "syncPart": {
          deliver(a, b, rng, 1 + rng.int(4));
          did("syncPart");
          if (a.order.some((c) => !b.has(c.id))) stats.partialStops++;
          break;
        }
      }
      checkP1();
    });

    // 全部同步到每台都有同一組修改（反向修改可能在同步途中才產生，所以多繞幾圈）
    const rngEnd = makeRng(sc.steps.length * 104729 + 17);
    const fullSync = () => {
      for (let round = 0; round < 4; round++) {
        for (const x of nodes) for (const y of nodes) if (x !== y) deliver(x, y, rngEnd);
        if (nodes.every((nd) => nd.signature() === nodes[0]!.signature())) return;
      }
      throw new Error("全部同步後修改集合仍不同");
    };
    fullSync();
    checkP1();
    const ref = nodes[0]!;
    const final = ref.derive();
    stats.changes = ref.order.length;
    stats.conflictsSeen = conflictIds.size;
    stats.reverts = final.state.reverts.length;

    // P2：同一組修改（含系統反向修改）換送達順序、換批次餵給新節點，狀態必須相同
    const all = ref.order;
    for (let k = 0; k < (opts.p2Orders ?? 2); k++) {
      const rng = makeRng(rngEnd.int(2 ** 31));
      const fresh = new Node(`p${k}`, variant, 0);
      let left = all.slice();
      while (left.length > 0) {
        const ready = left.filter((c) => fresh.ready(c));
        const batch = Math.min(1 + rng.int(3), ready.length);
        for (let i = 0; i < batch; i++) fresh.add(ready.splice(rng.int(ready.length), 1)[0]!);
        fresh.settle();
        left = left.filter((c) => !fresh.has(c.id));
      }
      const want = stateKey(final.state), got = stateKey(fresh.derive().state);
      if (fresh.signature() !== ref.signature()) fail("P2", `換順序重放後多產生了修改（第 ${k + 1} 次）：${fresh.order.filter((c) => !ref.has(c.id)).map((c) => c.id).join(", ")}`);
      else if (want !== got) fail("P2", `換順序重放得到不同狀態（第 ${k + 1} 次）：\n  ${want}\n  ${got}`);
    }

    // P3：每個（曾經的）衝突，輸的那一邊在它剛做完時的完整內文能從歷史逐字還原
    for (const p of final.overlapping) {
      const x = ref.changes.get(p.loser)!;
      const want = truth.get(x.id);
      const got = ref.checkout(new Set([...ref.ancestors(x.id), x.id]));
      if (want !== got) fail("P3", `輸方 ${x.id} 的當時內文還原不出來：要 ${JSON.stringify(want)}，得到 ${JSON.stringify(got)}`);
    }

    // P5：每個被撤的修改在合併後恰好一筆反向修改
    const byTarget = new Map<string, string[]>();
    for (const r of final.state.reverts) byTarget.set(r.target, [...(byTarget.get(r.target) ?? []), r.id]);
    for (const [target, ids] of byTarget) if (ids.length !== 1) fail("P5", `${target} 有 ${ids.length} 筆反向修改：${ids.join(", ")}`);
    for (const loser of final.losers) if (!byTarget.has(loser)) fail("P5", `輸方 ${loser} 沒有反向修改`);

    // P4：n0 解決它看到的全部衝突，送到每一台後衝突消失、文字相同
    const open = final.state.conflicts;
    if (open.length > 0) {
      const c = local(ref, "resolve", [], { resolves: open.map((x) => x.id) });
      void c;
      fullSync();
      const texts = nodes.map((nd) => nd.derive().state.text);
      for (const nd of nodes) {
        const left = nd.derive().state.conflicts.filter((x) => open.some((o) => o.id === x.id));
        if (left.length > 0) fail("P4", `${nd.agent} 收到解決修改後衝突仍在：${left.map((x) => x.id).join(", ")}`);
      }
      if (!texts.every((x) => x === texts[0])) fail("P4", `解決後文字不同：${texts.map((x) => JSON.stringify(x)).join(" | ")}`);
      checkP1();
    }
  } catch (e) {
    if (e instanceof PropErr) fail(e.prop, e.message);
    else fail("例外", (e as Error).stack ?? String(e));
  }
  return { failures, stats };
}

/** 縮小：反覆刪掉步驟（先大塊再單步），只要同一條性質仍然紅就保留刪減。 */
export function shrink(sc: Scenario, variant: Variant, prop: Prop, budgetMs = 20_000): Scenario {
  const stillFails = (s: Scenario) => runScenario(s, variant).failures.some((f) => f.prop === prop);
  const t0 = Date.now();
  let cur = sc;
  let chunk = Math.max(1, cur.steps.length >> 1);
  while (chunk >= 1 && Date.now() - t0 < budgetMs) {
    let changed = false;
    for (let i = 0; i + chunk <= cur.steps.length && Date.now() - t0 < budgetMs; ) {
      const cand = { ...cur, steps: cur.steps.slice(0, i).concat(cur.steps.slice(i + chunk)) };
      if (stillFails(cand)) { cur = cand; changed = true; } else i += chunk;
    }
    if (!changed) chunk >>= 1;
  }
  return cur;
}

export function describe(sc: Scenario): string {
  const f = (x: number) => x.toFixed(2);
  return [
    `節點 ${sc.nodes}，時鐘偏差 [${sc.skews.join(", ")}]，基底 ${JSON.stringify(sc.base)}`,
    ...sc.steps.map((s, i) => `  ${i + 1}. ${s.k} n${s.n}${["fork", "sync", "syncPart"].includes(s.k) ? `→n${s.m}` : ""} f=(${s.f.map(f).join(",")}) s=${JSON.stringify(s.s)} r=${s.r}`),
  ].join("\n");
}

// ---- P6：不同段落不衝突、同一段落衝突（兩個方向都測） ----

export function paragraphCase(seed: number, sameLine: boolean, firstFrom: 0 | 1, variant: Variant = "ok"): { ok: boolean; why?: string } {
  const rng = makeRng(seed);
  const a = new Node("n0", variant), b = new Node("n1", variant);
  const nLines = 2 + rng.int(4);
  const base = Array.from({ length: nLines }, () => word(rng, 2 + rng.int(3))).join("\n");
  b.add(a.local("user", insOps(0, base)));
  const la = rng.int(nLines);
  let lb = la;
  if (!sameLine) { lb = rng.int(nLines - 1); if (lb >= la) lb++; }
  // 各自在自己那一行做一個隨機的段內編輯（插入或刪除，不碰換行）
  const edit = (nd: Node, li: number, tag: string) => {
    const t = nd.derive().state.text;
    const L = lines(t)[li]!;
    const ops = L.len > 0 && rng.chance(0.4)
      ? delOps(L.start + rng.int(L.len), 1)
      : insOps(L.start + rng.int(L.len + 1), tag);
    return nd.local("user", ops);
  };
  const ca = edit(a, la, "XY"), cb = edit(b, lb, "ZW");
  const send = (from: Node, to: Node) => { for (const c of from.order) if (!to.has(c.id)) { to.add(c); to.settle(); } };
  // 兩個方向：先 n0→n1 或先 n1→n0（另一台在中間狀態也已經看得到兩筆）
  if (firstFrom === 0) { send(a, b); send(b, a); } else { send(b, a); send(a, b); }
  send(a, b);
  const sa = a.derive().state, sb = b.derive().state;
  if (stateKey(sa) !== stateKey(sb)) return { ok: false, why: "兩台狀態不同" };
  const pid = [ca.id, cb.id].sort().join("|");
  const has = sa.conflicts.some((c) => c.id === pid);
  if (sameLine && !has) return { ok: false, why: `同一段落卻沒有衝突（行 ${la}，${JSON.stringify(base)} → ${JSON.stringify(sa.text)}）` };
  if (!sameLine) {
    if (sa.conflicts.length > 0) return { ok: false, why: `不同段落（行 ${la}、${lb}）卻有衝突` };
    // 兩邊都生效：誰都沒被撤
    if (sa.reverts.length > 0) return { ok: false, why: "不同段落卻產生反向修改" };
    const effective = (c: Change) => c.ops[0]![1] > 0 || sa.text.includes(c.ops.map((o) => o[2]).join(""));
    if (!effective(ca) || !effective(cb)) return { ok: false, why: `有一邊沒生效：${JSON.stringify(sa.text)}` };
  }
  return { ok: true };
}
