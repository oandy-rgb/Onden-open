// 每一輪窮舉一個模組：設計（應該全部成立）與對照（各應找到文件記下的反例）。用 --main=<模組名> 選，--invariant 用模組說的那一條。
// 兩半：刪除與重建（WITH_SCOPE = false：一列、逐筆送達、任何順序、可遺失）；讀者範圍與外鍵（WITH_SCOPE = true：兩列、一包、快照、移出移回範圍）。

/** 刪除與重建，設計：逐單位的「看過」、結束的寫入仍算看過。 */
module deleteDesign {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 5, NODE_COUNT = 2, WITH_SCOPE = false).* from "./exchange"
}
/** 同上，三台、較少寫入。 */
module deleteDesign3 {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 4, NODE_COUNT = 3, WITH_SCOPE = false).* from "./exchange"
}
/** 對照一：刪除記整列每個來源一個號碼、結束的寫入整個不見（#2212 的現狀）。預期 XS3（finding 1）與 XS4（finding 4）有反例。 */
module deleteSeenPerRow {
  import exchange(SEEN_PER_UNIT = false, ENDED_KEEPS_CONTEXT = false, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 5, NODE_COUNT = 2, WITH_SCOPE = false).* from "./exchange"
}
/** 對照一之二：只把「看過」改成逐單位，結束的寫入仍整個不見。預期 XS4 有反例。 */
module deleteNoContext {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = false, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 5, NODE_COUNT = 2, WITH_SCOPE = false).* from "./exchange"
}
/** 讀者範圍與外鍵，設計：id 原樣存、讀時解析；快照和一包一樣記進度。 */
module scopeDesign {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 3, NODE_COUNT = 2, WITH_SCOPE = true).* from "./exchange"
}
/** 同上，三台、較多寫入。 */
module scopeDesign3 {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 4, NODE_COUNT = 3, WITH_SCOPE = true).* from "./exchange"
}
/** 對照二：讀不到被指的那一列時，收件端自己清空並蓋新標記（#2157 的錯）。預期 XS5 有反例。 */
module scopeClearMissingRef {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = true, SNAPSHOT_COPIES_HAVE = false,
    MAXW = 3, NODE_COUNT = 2, WITH_SCOPE = true).* from "./exchange"
}
/** 對照三：快照整份抄進度（README「擴大範圍時…不會補送」）。預期 XS2 有反例。 */
module scopeSnapshotCopiesHave {
  import exchange(SEEN_PER_UNIT = true, ENDED_KEEPS_CONTEXT = true, CLEAR_MISSING_REF = false, SNAPSHOT_COPIES_HAVE = true,
    MAXW = 3, NODE_COUNT = 2, WITH_SCOPE = true).* from "./exchange"
}
