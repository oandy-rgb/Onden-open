// 隨機的長歷史：步驟的參數是 0–1 的比例，刪掉前面的步驟後面的仍然有效（縮小靠這個）。
import { makeRng } from "../prng.js";
import { Replica } from "./editor.js";
import { actions, check, perform, Violation, type Act, type History, type Prop, type Step } from "./harness.js";
import { makeRef, shownChars, viewBlocks, type Change, type Variant } from "./model.js";

export interface RStep { kind: "act" | "sync"; d: number; from: number; t: Act["t"]; f: number; g: number }
export interface Scenario { devices: number; skews: number[]; doc: string; steps: RStep[] }

const WEIGHTS: Array<[Act["t"], number]> = [
  ["typeStart", 2], ["typeEnd", 3], ["delLast", 2], ["split", 1], ["join", 1], ["addLine", 2], ["addPara", 2], ["addBlank", 2], ["fillBlank", 3], ["delBlock", 1], ["tag", 1], ["move", 5], ["cut", 2], ["paste", 3], ["resolve", 2],
];

export function generate(seed: number, doc: string): Scenario {
  const rng = makeRng(seed);
  const devices = 2 + rng.int(3);
  const steps = Array.from({ length: 8 + rng.int(20) }, (): RStep => {
    let x = rng.next() * WEIGHTS.reduce((s, [, w]) => s + w, 0), t: Act["t"] = "move";
    for (const [k, w] of WEIGHTS) { if (x < w) { t = k; break; } x -= w; }
    const d = rng.int(devices);
    return { kind: rng.chance(0.3) ? "sync" : "act", d, from: (d + 1 + rng.int(devices - 1)) % devices, t, f: rng.next(), g: rng.next() };
  });
  return { devices, skews: Array.from({ length: devices }, () => rng.int(7)), doc, steps };
}

export interface Run { history: History; devices: Replica[]; done: Partial<Record<Act["t"] | "sync", number>> }

export function run(sc: Scenario, variant: Variant): Run {
  const founder = new Replica("base", variant);
  const base = founder.base(sc.doc);
  const bs = founder.state();
  const refs = viewBlocks(bs, shownChars(bs)).blocks.filter((b) => b.kind !== "blank").map((_, i) => makeRef(bs, shownChars(bs), i));
  const devices = Array.from({ length: sc.devices }, (_, i) => { const r = new Replica(`n${i}`, variant); r.clock = sc.skews[i]!; r.receive(base); return r; });
  const made: Change[] = [base], steps: Step[] = [], done: Run["done"] = {};
  const pending: Array<Change | null> = devices.map(() => null);
  for (const s of sc.steps) {
    const r = devices[s.d]!;
    if (s.kind === "sync") {
      // 只送一部分（照來源的記錄順序的前幾筆），就是「中間狀態」。
      const missing = devices[s.from]!.log.filter((c) => !r.has(c.id));
      if (missing.length === 0) continue;
      for (const c of missing.slice(0, 1 + Math.floor(s.f * missing.length))) r.receive(c);
      done.sync = (done.sync ?? 0) + 1;
      continue;
    }
    const can = actions(r, new Set([s.t]), pending[s.d]!);
    if (can.length === 0) continue;
    const act = can[Math.floor(s.f * can.length)]!;
    steps.push({ device: s.d, act });
    const c = perform(r, act, pending[s.d]!);
    made.push(c);
    done[act.t] = (done[act.t] ?? 0) + 1;
    if (act.t === "cut") pending[s.d] = c;
    if (act.t === "paste") pending[s.d] = null;
  }
  return { history: { changes: made, steps, refs }, devices, done };
}

export interface Fail { prop: Prop; msg: string }

export function failure(sc: Scenario, variant: Variant): Fail | null {
  try { check(run(sc, variant).history, variant, 6); return null; }
  catch (e) { return e instanceof Violation ? { prop: e.prop, msg: e.message } : { prop: "例外", msg: (e as Error).stack ?? String(e) }; }
}

/** 反覆刪步驟，同一條性質仍紅就保留刪掉的版本。 */
export function shrink(sc: Scenario, variant: Variant, prop: Prop): Scenario {
  let cur = sc;
  for (let again = true; again; ) {
    again = false;
    for (let i = cur.steps.length - 1; i >= 0; i--) {
      const next = { ...cur, steps: cur.steps.filter((_, j) => j !== i) };
      if (failure(next, variant)?.prop === prop) { cur = next; again = true; }
    }
  }
  return cur;
}

export const describe = (sc: Scenario) =>
  `裝置 ${sc.devices}，時鐘 [${sc.skews.join(",")}]，底稿 ${JSON.stringify(sc.doc)}\n` +
  sc.steps.map((s, i) => `  ${i + 1}. ${s.kind === "sync" ? `n${s.from}→n${s.d} f=${s.f.toFixed(2)}` : `n${s.d} ${s.t} f=${s.f.toFixed(2)}`}`).join("\n");
