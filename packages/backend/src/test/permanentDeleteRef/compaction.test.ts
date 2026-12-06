/**
 * 參考模型自己的性質 7（第 2.12 節第 2 點）：每個世界算出穩定的邊界 `F`（每個來源、每一台自己算出的 `acked` 的最小值；
 * `acked` 只看這台收到過的元素，一個號碼的元素收齊才算握有，`model.ts` 的 `ackedOf`），
 * 拿每一台照 `F` 壓實，和那個世界**將來**任何一台的狀態收件，檢視要和沒壓實時直接合併相同（7a、7b）；同一個 `F` 壓實過的狀態之間
 * 用 `receive` 收件仍然交換、結合、冪等（7c）。順序固定，沒有亂數。
 * 「收到」照第 2.8 節：收到之後被 `norm` 去掉的也算收到（`received` 記的是收到過的步驟，不是現在存著的）。
 * 送達可能不照因果順序：「按掉」可能比讓那一代死掉的刪除先到某一台。3 台 × 4 次是看得到這件事的最小大小（固定情境在 scenarios.test.ts）。
 */
import { describe, expect, it } from "vitest";
import { compact, SPEC, type State, stateEquals, type Variant } from "../helpers/permanentDeleteRef/model.js";
import {
  type Action,
  type ExploreOptions,
  exploreWithFutures,
  stateOfDevice,
  type World,
} from "../helpers/permanentDeleteRef/explore.js";
import {
  compactedReceiveLaws,
  compactionKeepsViews,
  stableFrontier,
} from "../helpers/permanentDeleteRef/properties.js";

/** 找到第一個違反就停（負向對照只要知道「找得到」，不必走完）。 */
class FoundViolation extends Error {}

/**
 * 走一個大小；`compacting`＝有非空 `F` 的世界數，`dropped`＝壓實真的丟了東西的（世界 × 台）數（確認檢查不是空轉）。
 * `stopAtFirst` 時找到第一個違反就停。
 */
function runCompaction(
  opts: ExploreOptions,
  on: "state" | "view" = "state",
  stopAtFirst = false,
): { worlds: number; compacting: number; dropped: number; violations: string[] } {
  const v: Variant = opts.variant ?? SPEC;
  const violations: string[] = [];
  let compacting = 0;
  let dropped = 0;
  const onWorld = (w: World, futures: ReadonlyMap<string, State>): void => {
    const F = stableFrontier(w, v);
    if (F.size === 0) return;
    compacting++;
    for (const d of w.devices) {
      const S = stateOfDevice(d);
      if (!stateEquals(compact(F, S, v), S)) dropped++;
    }
    const fut: State[] = [...futures.values()];
    for (const x of [...compactionKeepsViews(w, fut, v), ...compactedReceiveLaws(w, v, on)]) {
      if (violations.length < 20) violations.push(x);
    }
    if (stopAtFirst && violations.length > 0) throw new FoundViolation();
  };
  let worlds = 0;
  try {
    worlds = exploreWithFutures(opts, onWorld);
  } catch (e) {
    if (!(e instanceof FoundViolation)) throw e;
  }
  return { worlds, compacting, dropped, violations };
}

const ACTIONS: Action[] = ["create", "title", "rename", "purge", "dismiss"];

describe("參考模型：性質 7（壓實不改變結果）的窮舉", () => {
  it("2 台 × 4 次本機操作：7a、7b、7c 都成立", () => {
    const r = runCompaction({ nodes: 2, localOps: 4, actions: ACTIONS });
    expect(r.violations).toEqual([]);
    expect(r.compacting).toBeGreaterThan(1000);
    expect(r.dropped).toBeGreaterThan(1000);
  }, 120_000);

  it("3 台 × 3 次本機操作：7a、7b、7c 都成立", () => {
    const r = runCompaction({ nodes: 3, localOps: 3, actions: ["create", "title", "purge", "dismiss"] });
    expect(r.violations).toEqual([]);
    expect(r.compacting).toBeGreaterThan(1000);
    expect(r.dropped).toBeGreaterThan(1000);
  }, 120_000);

  it("2 台 × 5 次本機操作：7a、7b、7c 都成立", () => {
    const r = runCompaction({ nodes: 2, localOps: 5, actions: ACTIONS });
    expect(r.violations).toEqual([]);
    expect(r.dropped).toBeGreaterThan(10_000);
  }, 120_000);

  it("3 台 × 4 次本機操作（建立、改標題、刪除、按掉）：7a、7b、7c 都成立（7c 比狀態本身）", () => {
    const r = runCompaction({ nodes: 3, localOps: 4, actions: ["create", "title", "purge", "dismiss"] });
    expect(r.violations).toEqual([]);
    expect(r.dropped).toBeGreaterThan(100_000);
  }, 300_000);

  it("只送一部分（一步寫下的元素拆開各自送）：2 台 × 4 次：7a、7b、7c 都成立", () => {
    const r = runCompaction({ nodes: 2, localOps: 4, actions: ["create", "title", "rename", "purge", "dismiss"], pieces: true });
    expect(r.violations).toEqual([]);
    expect(r.dropped).toBeGreaterThan(10_000);
  }, 300_000);

  it("只送一部分、建立帶兩個欄位：2 台 × 4 次（建立、改網址代稱、改標題、刪除、按掉）：7a、7b、7c 都成立", () => {
    const r = runCompaction({ nodes: 2, localOps: 4, actions: ["createWithSlug", "slug", "title", "purge", "dismiss"], pieces: true });
    expect(r.violations).toEqual([]);
    expect(r.dropped).toBeGreaterThan(1000);
  }, 300_000);

  it("負向對照第 12 條（`acked` 收到一個號碼的任一份就算）：只送一部分 2 台 × 3 次（建立、改名）照提案沒有違反、照任一份找得到 7a 的違反", () => {
    // 改名（同一個號碼寫標題與網址代稱）的標題那格先到：照任一份算，F 已含那個號碼，之後到的網址代稱被 receive 當成「≤ F 而這台沒有」丟掉。
    // 正、負兩邊同一個大小，負向對照不會因為窮舉走不到而空轉。F 由每一台自己收到過的元素算（ackedOf），不是看全世界。
    const opts: ExploreOptions = { nodes: 2, localOps: 3, actions: ["create", "rename"], pieces: true };
    expect(runCompaction(opts).violations).toEqual([]);
    const r = runCompaction({ ...opts, variant: { ...SPEC, frontierBy: "anyPiece" } }, "state", true);
    expect(r.violations.some((x) => x.startsWith("7a"))).toBe(true);
  }, 120_000);

  it("負向對照第 11 條（按掉不看它依賴的刪除）：3 台 × 4 次找得到性質 7 的違反", () => {
    const r = runCompaction({
      nodes: 3,
      localOps: 4,
      actions: ["create", "title", "purge", "dismiss"],
      variant: { ...SPEC, stableDismissBy: "ownDot" },
    }, "state", true);
    expect(r.violations.some((x) => x.startsWith("7"))).toBe(true);
  }, 300_000);

  it("負向對照第 8 條（用被按掉那筆的號碼判斷穩定）：2 台 × 4 次找得到性質 7 的違反", () => {
    const r = runCompaction({
      nodes: 2,
      localOps: 4,
      actions: ["create", "title", "purge", "dismiss"],
      variant: { ...SPEC, stableDismissBy: "itemDots" },
    });
    expect(r.violations.some((x) => x.startsWith("7"))).toBe(true);
  }, 120_000);
});

