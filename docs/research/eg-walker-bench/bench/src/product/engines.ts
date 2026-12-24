// 要比的實作清單：每一個都是「歷史進、文字出」。多一個引擎＝ENGINES 多一筆，比對、縮小、報告都不用改。
// 歷史只有一個來源：packages/backend/src/test/helpers/replayHistories.ts。
import { replayMerge } from "../../../../../../packages/backend/src/services/bodyReplay/index.js";
import type { History, Written } from "../../../../../../packages/backend/src/test/helpers/replayHistories.js";
import { dtBuild } from "../dtBuild.js";
import { loadDt, reloadDt } from "../dtLoader.node.js";
import { buildRefLog, ref } from "../refAdapter.js";
import type { History as BenchHistory, PatchOp, Txn } from "../types.js";
import { origin } from "./load.js";
import { checkoutFugueMax } from "./referenceMax.js";

export type Engine = {
  name: string;
  /** 我們的引擎（要檢查的）；false 是拿來對照的官方實作。 */
  ours: boolean;
  /** 整份歷史合併後的文字。做不出來就丟例外（比對把它當成一種不同）。 */
  text(history: History): string;
};

/** 同一段歷史給參考實作與 diamond-types：一個版本一筆交易，位置換成逐步套用的座標；第一筆是起點。
 *  起點前面固定加一個「^」（起點是空字串時兩邊也有一筆可當父版本），它排最前面，比對時去掉。 */
function benchHistory(h: History): { history: BenchHistory; textBefore: string[] } {
  const txns: Txn[] = [];
  const textBefore: string[] = [];
  const endOf = new Map<string, number>();
  let lv = 0;
  const add = (key: string, agent: string, parents: number[], ops: PatchOp[], before: string) => {
    txns.push({ agent, start: lv, parents, ops });
    textBefore.push(before);
    lv += ops.reduce((n, o) => n + (o[1] > 0 ? o[1] : o[2].length), 0);
    endOf.set(key, lv - 1);
  };
  add(h.base.key, "0", [], [[0, 0, "^" + h.base.text]], "");
  for (const e of h.edits) {
    const ops: PatchOp[] = [];
    let offset = 1;
    for (const [pos, del, ins] of e.ops) {
      if (del > 0) ops.push([pos + offset, del, ""]);
      if (ins !== "") ops.push([pos + offset, 0, ins]);
      offset += ins.length - del;
    }
    // diamond-types 要父版本由小到大；沒排好它會當掉（Position not in named leaf）。
    add(e.key, origin(e.key.split(":")[1]!), e.parents.map((p) => endOf.get(p)!).sort((a, b) => a - b), ops, "^" + e.before);
  }
  return { history: { txns }, textBefore };
}

let dt = await loadDt();

/** 作者的參考實作，右原點換成 FugueMax（定案的規則，docs/decisions/body-insert-order.md）。 */
export const fugueMax: Engine = { name: "reference (FugueMax)", ours: false, text: (h) => checkoutFugueMax(buildRefLog(benchHistory(h).history)).slice(1) };

export const diamondTypes: Engine = {
  name: "diamond-types",
  ours: false,
  text(h) {
    const { history, textBefore } = benchHistory(h);
    try {
      const { ol } = dtBuild(dt, history, (i) => textBefore[i]!);
      const branch = ol.checkout();
      const text = branch.get().slice(1);
      branch.free();
      ol.free();
      return text;
    } catch (error) {
      // 當掉過的 wasm 實例之後的每一次呼叫都會失敗：換一個，下一段歷史的結果才是它自己的。
      dt = reloadDt();
      throw error;
    }
  },
};

/** 原樣的參考實作（Fugue 版右原點）。不是要相同的對象：只用來認出第 3.6 節 (a) 那種已知差別。 */
export const plainFugue: Engine = { name: "reference as published (Fugue)", ours: false, text: (h) => ref.checkoutSimpleString(buildRefLog(benchHistory(h).history)).slice(1) };

/** 一個和產品重播引擎同介面的 replayMerge 包成 Engine（breaks.ts 的故意寫壞版本也走這裡）。 */
export function replayEngine(name: string, replay: typeof replayMerge): Engine {
  return {
    name,
    ours: true,
    text(h) {
      const result = replay({ base: h.base, edits: h.edits });
      if (!result.ok) throw new Error(result.reason);
      return result.text;
    },
  };
}

export const ENGINES: readonly Engine[] = [replayEngine("onden replay (services/bodyReplay)", replayMerge), fugueMax, diamondTypes];

/** 產生歷史時，一個有好幾個父版本的文字問參考實作，不問要檢查的引擎（位置不能來自被檢查的那一邊）。 */
export const textAt = (base: History["base"], edits: readonly Written[]): string => fugueMax.text({ base, edits: [...edits], nodes: [] });
