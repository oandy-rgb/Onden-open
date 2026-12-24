// diamond-types 的 oplog 從測試台的 History 建起來：四個實作的轉接（impls.ts）與產品引擎的比對（product/engines.ts）共用。
// 不 import 任何產品程式，比對那一邊只裝測試台自己的套件就跑得起來。
import { TextBuf } from "./textBuf.js";
import type { History } from "./types.js";
import type { Dt } from "./dtLoader.node.js";

interface DtBuilt { bytes: Uint8Array; lvOf: (ourLv: number) => number; ol: InstanceType<Dt["OpLog"]> }

/** 依 History 建 DT oplog。shadowStart(i)＝第 i 筆交易所依據的文字（base 交易回傳 ""）。DT 以 unicode 字元計位。 */
export function dtBuild(dt: Dt, h: History, shadowStart: (i: number) => string): DtBuilt {
  const ol = new dt.OpLog("base");
  const ends: Array<{ our0: number; ourLen: number; dtLast: number }> = [];
  const lvOf = (p: number): number => {
    for (const e of ends) if (p >= e.our0 && p < e.our0 + e.ourLen) {
      if (p !== e.our0 + e.ourLen - 1) throw new Error("DT 轉接：父版本落在操作中間（情境只會落在邊界）");
      return e.dtLast;
    }
    throw new Error(`DT 轉接：找不到 LV ${p}`);
  };
  let first = true;
  h.txns.forEach((t, i) => {
    ol.setAgent(t.agent);
    const shadow = TextBuf.from(shadowStart(i));
    let parents: number[] = t.parents.map(lvOf);
    let our = t.start;
    for (const [pos, del, ins] of t.ops) {
      const posCp = pos - shadow.astralBefore(pos);
      let last: number;
      if (del > 0) {
        const gone = shadow.slice(pos, del);
        const cp = [...gone].length;
        last = ol.del(posCp, cp, first && parents.length === 0 ? undefined : new Uint32Array(parents));
        shadow.delete(pos, del);
        ends.push({ our0: our, ourLen: del, dtLast: last });
        our += del;
      } else {
        last = ol.ins(posCp, ins, first && parents.length === 0 ? undefined : new Uint32Array(parents));
        shadow.insert(pos, ins);
        ends.push({ our0: our, ourLen: ins.length, dtLast: last });
        our += ins.length;
      }
      first = false;
      parents = [last];
    }
  });
  return { bytes: ol.toBytes(), lvOf, ol };
}
