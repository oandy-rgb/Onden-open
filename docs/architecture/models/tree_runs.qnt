// 樹那一半（tree.qnt）每一輪一個模組：設計（應該全部成立）與對照（各應找到文件第 5.4 節記下的反例）。用 --main=<模組名> 選，--invariant 用模組說的那一條。

/** 設計：切環、本機檢查、垃圾桶的檢視都開。TreeSafety 應該成立；XT4b 預期有反例（#2287，題目 XQ7）。 */
module treeDesign {
  import tree(CUT_LOOPS = true, LOCAL_CHECK = true, TRASH_VIEW = true, MAXW = 3, NODE_COUNT = 2).* from "./tree"
}
/** 對照一：合併後不切環。預期 XT1 有反例：一台先把 c 搬到 b 底下、再把 a 搬到 c 底下，另一台只先收到後一筆（送達不照因果順序），就看到 a、c 互為父層。 */
module treeNoCut {
  import tree(CUT_LOOPS = false, LOCAL_CHECK = true, TRASH_VIEW = true, MAXW = 3, NODE_COUNT = 2).* from "./tree"
}
/** 對照二：本機移動不檢查「搬到自己底下」。預期 XT6 有反例：一台把 a 搬到自己的子筆記 c 底下，這個知情的移動被切環推翻。 */
module treeNoLocalCheck {
  import tree(CUT_LOOPS = true, LOCAL_CHECK = false, TRASH_VIEW = true, MAXW = 3, NODE_COUNT = 2).* from "./tree"
}
/** 對照三：沒有 4.9 的垃圾桶檢視。預期 XT4 有反例：一台先丟 c、再丟 a（第二筆只寫 a），另一台只先收到後一筆，活的 c 就在垃圾桶裡的 a 底下。 */
module treeNoTrashView {
  import tree(CUT_LOOPS = true, LOCAL_CHECK = true, TRASH_VIEW = false, MAXW = 3, NODE_COUNT = 2).* from "./tree"
}
