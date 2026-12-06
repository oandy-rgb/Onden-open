/**
 * 參考模型自己的性質 1–6，在小的大小上窮舉（提案第 6.5 節）：走遍每一個交錯，收集每一個世界裡同時存在的狀態
 * （每一台、上一個世界的每一台、收到全部的轉送台），兩兩、三三檢查 join 的三條；每一步檢查膨脹與不復活；每個世界檢查收斂、
 * 舊一代不是頭、看過的不見而沒看過的進救回、刪除只結束刪的人握有的（XS3）。順序固定，沒有亂數。性質 7 在 compaction.test.ts。
 * 送達可能不照因果順序（提案第 2.11 節的前提）：窮舉器本來就把每一步各自、任意先後送；`pieces` 再把一步寫下的元素拆開各自送。
 * 模型：src/test/helpers/permanentDeleteRef/model.ts。
 */
import { describe, expect, it } from "vitest";
import { merge, EMPTY, SPEC, type State, stateKey, type Variant, view } from "../helpers/permanentDeleteRef/model.js";
import { type Action, type ExploreOptions, exploreRef, stateOfDevice, type World } from "../helpers/permanentDeleteRef/explore.js";
import {
  convergence,
  joinLaws,
  oldGenNotHead,
  purgeEndsOnlyHeld,
  receivedCells,
  seenGoneUnseenRescued,
  transitionChecks,
} from "../helpers/permanentDeleteRef/properties.js";

const ALL: Action[] = ["create", "title", "slug", "rename", "cardPut", "cardRemove", "purge", "dismiss"];

interface ExhaustiveReport {
  worlds: number;
  states: number;
  violations: string[];
  /** 走到過的情形各有幾個世界（確認檢查不是空轉：有救回、有按掉、有重建、有比建立先到的寫入、有衝突）。 */
  reached: { rescue: number; dismissed: number; remade: number; pending: number; conflict: number };
}

/** 找到第一個違反就停（負向對照只要知道「找得到」，不必走完）。 */
class FoundViolation extends Error {}

/** 走一個大小，回報違反（每一類最多留幾條）；`stopAtFirst` 時找到第一個就停。 */
function runExhaustive(opts: ExploreOptions, stopAtFirst = false): ExhaustiveReport {
  const v: Variant = opts.variant ?? SPEC;
  const violations: string[] = [];
  const note = (xs: string[]): void => {
    for (const x of xs) if (violations.length < 20) violations.push(x);
    if (stopAtFirst && violations.length > 0) throw new FoundViolation();
  };
  const ids = new Map<string, number>();
  const id = (S: State): number => {
    const k = stateKey(S);
    let n = ids.get(k);
    if (n === undefined) ids.set(k, (n = ids.size));
    return n;
  };
  const checkedPools = new Set<string>();
  const reached = { rescue: 0, dismissed: 0, remade: 0, pending: 0, conflict: 0 };
  const onWorld = (w: World, parent: World | null): void => {
    const all = [...w.shipments.values()].reduce((S, s) => merge(S, s.delta, v), EMPTY);
    const pool = [...w.devices.map(stateOfDevice), ...(parent ? parent.devices.map(stateOfDevice) : []), all];
    const unique = [...new Map(pool.map((S) => [id(S), S])).entries()].sort(([a], [b]) => a - b);
    const poolKey = unique.map(([n]) => n).join(",");
    if (!checkedPools.has(poolKey)) {
      checkedPools.add(poolKey);
      note(joinLaws(unique.map(([, S]) => S), v));
    }
    note(convergence(w, v));
    w.devices.forEach((d, i) => {
      const S = stateOfDevice(d);
      const known = receivedCells(w, i);
      note(oldGenNotHead(S, known, v));
      note(seenGoneUnseenRescued(S, known, v));
      note(purgeEndsOnlyHeld(w, i, v));
      const r = view(S, v);
      if (r.rescue.length > 0) reached.rescue++;
      if (S.dismissals.size > 0) reached.dismissed++;
      if (r.life >= 3) reached.remade++;
      if (r.pending.length > 0) reached.pending++;
      if (Object.values(r.heads).some((h) => h.length > 1)) reached.conflict++;
    });
  };
  let worlds = 0;
  try {
    worlds = exploreRef(opts, { onWorld, onTransition: (t) => note(transitionChecks(t, v)) });
  } catch (e) {
    if (!(e instanceof FoundViolation)) throw e;
  }
  return { worlds, states: ids.size, violations, reached };
}

describe("參考模型：性質 1–6 的窮舉（第 6.5 節）", () => {
  it("只送一部分（一步寫下的元素拆開各自送）：2 台 × 4 次本機操作，全部動作：沒有違反", () => {
    const r = runExhaustive({ nodes: 2, localOps: 4, actions: ALL, pieces: true });
    expect(r.violations).toEqual([]);
    expect(r.worlds).toBeGreaterThan(100_000);
    for (const n of Object.values(r.reached)) expect(n).toBeGreaterThan(0);
  }, 300_000);

  it("不照因果順序送達、刪除的「看過」記號碼＋欄位：2 台 × 5 次（建立、改標題、改網址代稱、改名、刪除）沒有違反", () => {
    // 第 2.11 節性質 5 的反例要五個操作：改標題、改名、再改網址代稱，刪的人只收到最後一筆就刪（固定情境在 scenarios.test.ts）。
    const r = runExhaustive({ nodes: 2, localOps: 5, actions: ["create", "title", "rename", "slug", "purge"] });
    expect(r.violations).toEqual([]);
    expect(r.worlds).toBeGreaterThan(50_000);
  }, 300_000);

  it("負向對照第 10 條（刪除的「看過」只記號碼）：同樣的大小找得到「沒看過的默默不見」", () => {
    const r = runExhaustive({
      nodes: 2,
      localOps: 5,
      actions: ["create", "title", "rename", "slug", "purge"],
      variant: { ...SPEC, seenBy: "dot" },
    }, true);
    expect(r.violations.some((x) => x.startsWith("沒看過的："))).toBe(true);
  }, 300_000);

  it("只送一部分、建立帶兩個欄位（不含改名）：2 台 × 4 次（建立、改網址代稱、改標題、刪除）沒有違反", () => {
    // 改名不是反例一的必要條件：建立同一個號碼寫的兩格分開到也做得出來（scenarios.test.ts 第四則的另一條路）。
    const r = runExhaustive({ nodes: 2, localOps: 4, actions: ["createWithSlug", "slug", "title", "purge"], pieces: true });
    expect(r.violations).toEqual([]);
    expect(r.worlds).toBeGreaterThan(10_000);
  }, 300_000);

  it("負向對照第 10 條、建立帶兩個欄位（不含改名）：只送一部分 2 台 × 3 次（建立、改網址代稱、刪除）找得到「沒握有卻被結束」", () => {
    const r = runExhaustive({
      nodes: 2,
      localOps: 3,
      actions: ["createWithSlug", "slug", "purge"],
      pieces: true,
      variant: { ...SPEC, seenBy: "dot" },
    }, true);
    expect(r.violations.some((x) => x.startsWith("沒握有卻被結束："))).toBe(true);
  }, 120_000);

  it("2 台 × 4 次本機操作，全部動作：沒有違反", () => {
    const r = runExhaustive({ nodes: 2, localOps: 4, actions: ALL });
    expect(r.violations).toEqual([]);
    expect(r.worlds).toBeGreaterThan(10_000);
    for (const n of Object.values(r.reached)) expect(n).toBeGreaterThan(0);
  }, 120_000);

  it("3 台 × 3 次本機操作，全部動作：沒有違反", () => {
    const r = runExhaustive({ nodes: 3, localOps: 3, actions: ALL });
    expect(r.violations).toEqual([]);
    expect(r.worlds).toBeGreaterThan(10_000);
    // 3 次操作不夠「建立、寫入、刪除、按掉」，所以這個大小沒有按掉（2 台 × 4 次有）。
    for (const [k, n] of Object.entries(r.reached)) if (k !== "dismissed") expect(n).toBeGreaterThan(0);
  }, 120_000);

  it("負向對照第 9 條（`dismissed` 只記號碼）：2 台 × 4 次找得到性質 5 的違反", () => {
    const r = runExhaustive({
      nodes: 2,
      localOps: 4,
      actions: ["create", "rename", "title", "purge", "dismiss"],
      variant: { ...SPEC, dismissedBy: "dotOnly" },
    });
    expect(r.violations.some((x) => x.startsWith("沒看過的："))).toBe(true);
  }, 120_000);

  it("初稿的 `dismiss`（只記按的那幾格）：2 台 × 5 次找得到「沒看過的默默不見」；同樣的大小照提案沒有", () => {
    // 結合律的反例要三台（第 6.6 節第一則，在 scenarios.test.ts）；兩台時同一個錯以性質 5 的形式出現：
    // c 取代 b、c 被按掉，b 失去見證卻沒進救回。
    const opts: ExploreOptions = { nodes: 2, localOps: 5, actions: ["create", "title", "purge", "dismiss"] };
    expect(runExhaustive(opts).violations).toEqual([]);
    const r = runExhaustive({ ...opts, variant: { ...SPEC, dismissItems: "clickedOnly" } });
    expect(r.violations.some((x) => x.startsWith("沒看過的："))).toBe(true);
  }, 120_000);
});
