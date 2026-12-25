// 產品引擎（packages/backend/src/services/bodyReplay）的比對與量測共用：把公開 trace 與隨機歷史轉成兩邊的輸入。
import type { replayMerge } from "../../../../../../packages/backend/src/services/bodyReplay/index.js";

export type ReplayEdit = Parameters<typeof replayMerge>[0]["edits"][number];
import { loadRaw, type SeqTxn } from "../tiebreak/realSeq.js";
import { loadTrace } from "../traces.js";

/** agent 名 → 小寫十六進位：引擎把來源一律轉小寫，這樣轉不改變原本的字串順序。 */
export const origin = (agent: string): string => [...agent].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");

export const BASE = { key: "g:trace", text: "" };
export const UNBOUNDED = { steps: Number.MAX_SAFE_INTEGER, characters: Number.MAX_SAFE_INTEGER };

/** trace 的一個 patch＝一個版本：同一筆交易裡的前後相接，序號用交易第一個單位的真實序號。 */
function editsOf(txns: SeqTxn[]): ReplayEdit[] {
  const edits: ReplayEdit[] = [];
  const endOf = new Map<number, string>(); // 交易最後一個單位的 LV → 最後一個版本
  for (const t of txns) {
    let parents = t.parents.length === 0 ? [BASE.key] : t.parents.map((lv) => endOf.get(lv)!);
    let units = 0;
    t.ops.forEach((op, i) => {
      const key = `s:${origin(t.agent)}:${t.seqStart}:${i + 1}`;
      edits.push({ key, parents, ops: [op] });
      parents = [key];
      units += op[1] > 0 ? op[1] : op[2].length;
    });
    endOf.set(t.start + units - 1, parents[0]!);
  }
  return edits;
}

export const TRACES = ["automerge-paper", "seph-blog1", "friendsforever", "clownschool", "node_nodecc", "git-makefile"] as const;
const RAW: Record<string, string> = { friendsforever: "ff-raw.json", node_nodecc: "node_nodecc-raw.json", "git-makefile": "git-makefile-raw.json" };

export function traceEdits(id: (typeof TRACES)[number]): { edits: ReplayEdit[]; endContent: string } {
  if (RAW[id]) {
    const raw = loadRaw(RAW[id]!);
    return { edits: editsOf(raw.txns), endContent: raw.endContent };
  }
  // 這三份沒有序號：沿用載入器的 LV（同一個 agent 內只增不減）。
  const { history } = loadTrace(id);
  return { edits: editsOf(history.txns.map((t) => ({ ...t, seqStart: t.start }))), endContent: history.endContent! };
}
