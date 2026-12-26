// 修改紀錄的編碼（block-model.md 第 9 節）。encode 只看寫的那台當下有的東西；decode 只看 JSON，不看記憶體裡的 Change。
// 字元身分＝[產生它的版本, 這個版本打進去的第幾個字]；刪除、搬移、取消刪除都指身分，不指位置。
import { bodyOf, replay, State, type Change, type Variant } from "./model.js";

export const MERGE_RULE = 1;
/** 一段連號的字元身分：[版本, 起始序號, 幾個]。 */
export type Run = [v: string, n: number, len: number];
export type Ref = [v: string, n: number];
export interface Row {
  v: string; agent: string; seq: number; at: number; parents: string[]; rule: number;
  /** 父版本正文 → 這版正文，格式和現在的 note_body_edits.ops 相同。只用來核對與給人看；重放不用它。 */
  ops: Array<[number, number, string]>;
  /** 新打的字，照打的順序：[打在誰後面, 字]。同一段裡後面的字接在前一個字後面。 */
  new: Array<[after: Ref | null, text: string]>;
  del: Run[];
  move?: { pickup: string; from: Ref; stop: Ref | null; after: Ref | null; front?: true; ends: Run[]; section?: true };
  undo?: { chars: Run[]; only?: string };
  resolves?: string[];
  detached?: Run[];
}

/** 寫的那台：這份歷史（因果順序）裡每一筆 → 一列。 */
export function encode(changes: readonly Change[], variant: Variant = "ok"): Row[] {
  const refs = new Map<string, Ref>();
  const anc = replay(changes, variant).anc;
  return changes.map((c) => {
    const inserted = c.units.flatMap((u) => (u.k === "ins" ? [u] : []));
    inserted.forEach((u, i) => refs.set(u.id, [c.id, i]));
    const ref = (id: string): Ref => refs.get(id)!;
    const runs = (ids: readonly string[]): Run[] => ids.map(ref).reduce<Run[]>((out, [v, n]) => {
      const last = out.at(-1);
      if (last && last[0] === v && last[1] + last[2] === n) last[2]++;
      else out.push([v, n, 1]);
      return out;
    }, []);
    const state = (keep: (id: string) => boolean) => replay(changes.filter((x) => keep(x.id)), variant);
    const before = state((id) => anc.get(c.id)!.has(id));
    const after = state((id) => id === c.id || anc.get(c.id)!.has(id));
    const charAt = (key: string | null) => (key === null ? null : ref(after.slots.find((s) => s.key === key)!.char));
    const newRuns: Row["new"] = [];
    let prev: string | null = null;
    for (const u of inserted) {
      const left = u.left === null ? null : after.slots.find((s) => s.key === u.left)!.char;
      if (newRuns.length > 0 && left === prev) newRuns.at(-1)![1] += u.ch;
      else newRuns.push([left === null ? null : ref(left), u.ch]);
      prev = u.id;
    }
    const row: Row = {
      v: c.id, agent: c.agent, seq: c.seq, at: c.at, parents: c.parents, rule: MERGE_RULE,
      ops: diff(bodyOf(before.str(before.mergedChars())), bodyOf(after.str(after.mergedChars()))),
      new: newRuns,
      del: runs(c.units.flatMap((u) => (u.k === "del" ? [u.char] : []))),
    };
    if (c.move) {
      // 範圍＝拿起那一版的顯示順序裡，從第一個字到 stop（不含）的全部，含已刪掉的。
      // 自己拿起的（拖拉）：這一列的字打完、還沒搬的那一刻。剪下貼回：剪下那一版。
      const picked = c.move.pickup === c.id
        ? replay([...changes.filter((x) => anc.get(c.id)!.has(x.id)), { ...c, move: undefined, undel: [] }], variant)
        : state((id) => id === c.move!.pickup || anc.get(c.move!.pickup)!.has(id));
      const order = picked.displayOrder();
      const last = order.indexOf(c.move.chars.at(-1)!);
      row.move = {
        pickup: c.move.pickup, from: ref(c.move.chars[0]!), stop: order[last + 1] === undefined ? null : ref(order[last + 1]!),
        after: charAt(c.move.behind ?? c.move.left), ...(c.move.behind ? { front: true as const } : {}), ends: runs(c.move.ends), ...(c.move.section ? { section: true as const } : {}),
      };
    }
    if (c.undel.length > 0) row.undo = { chars: runs(c.undel), ...(c.undelOnly ? { only: c.undelOnly } : {}) };
    if (c.resolves.length > 0) row.resolves = c.resolves;
    if (c.detached?.length) row.detached = runs(c.detached);
    return row;
  });
}

/** 只用 JSON 重放。rows 要照因果順序。每一列的位置都在「只有它祖先」的狀態上解。 */
export function decode(rows: readonly Row[], variant: Variant = "ok"): State {
  const id = ([v, n]: Ref): string => `${v}/${n}`;
  const ids = (runs: readonly Run[]) => runs.flatMap(([v, n, len]) => Array.from({ length: len }, (_, i) => id([v, n + i])));
  // 同一點的先後用 (agent, seq)：字元代號的 seq＝版本的 seq＋它是第幾個新字。
  const real = new Map<string, string>();
  const changes: Change[] = [];
  const known = (r: Ref) => real.get(id(r))!;
  const ancestors = new Map<string, Set<string>>();
  const at = (version: ReadonlySet<string>) => replay(changes.filter((x) => version.has(x.id)), variant);
  for (const row of rows) {
    const anc = new Set(row.parents.flatMap((p) => [p, ...ancestors.get(p)!]));
    ancestors.set(row.v, anc);
    const st = at(anc);
    const slotOf = (r: Ref | null) => (r === null ? null : st.winner.get(known(r))!.key);
    const rightOf = (key: string | null) => st.slots[(key === null ? -1 : st.slots.findIndex((s) => s.key === key)) + 1]?.key ?? null;
    if (row.rule !== MERGE_RULE) throw new Error(`不認得的合併規則版本 ${row.rule}`);
    let n = 0;
    for (const [, text] of row.new) for (const _ of text) { real.set(id([row.v, n]), `${row.agent}:${row.seq + n}`); n++; }
    const c: Change = {
      id: row.v, agent: row.agent, seq: row.seq, at: row.at, parents: row.parents, units: [], patch: [],
      undel: row.undo ? ids(row.undo.chars).map((x) => real.get(x)!) : [], resolves: row.resolves ?? [],
      ...(row.undo?.only ? { undelOnly: row.undo.only } : {}),
      ...(row.detached ? { detached: ids(row.detached).map((x) => real.get(x)!) } : {}),
    };
    st.begin(c);
    const unit = (u: Change["units"][number]) => { c.units.push(u); st.unit(c, u); };
    let k = 0;
    for (const [after, text] of row.new) {
      let left = slotOf(after);
      for (const ch of text) {
        const charId = known([row.v, k++]);
        unit({ k: "ins", id: charId, ch, left, right: rightOf(left) });
        left = charId;
      }
    }
    for (const x of ids(row.del)) unit({ k: "del", char: real.get(x)! });
    if (row.move) {
      const m = row.move;
      const picked = m.pickup === row.v ? st : at(new Set([m.pickup, ...ancestors.get(m.pickup)!]));
      const order = picked.displayOrder();
      const chars = order.slice(order.indexOf(known(m.from)), m.stop === null ? order.length : order.indexOf(known(m.stop)));
      const behind = slotOf(m.after);
      const right = rightOf(behind);
      // front：放在 right 前面（P2b），左原點是 right 那個位置的左原點。
      const left = m.front ? st.slots.find((s) => s.key === right)!.left : behind;
      c.move = { pickup: m.pickup, chars, left, right, ends: ids(m.ends).map((x) => real.get(x)!), ...(m.section ? { section: true } : {}) };
      st.move(c);
    }
    st.undo(c, c.undel);
    changes.push(c);
  }
  return replay(changes, variant);
}

/** 一段取代：和現在存檔算出的修改同一種格式（不切半個代理對）。 */
function diff(a: string, b: string): Array<[number, number, string]> {
  if (a === b) return [];
  let p = 0, s = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [[p, a.length - p - s, b.slice(p, b.length - s)]];
}
