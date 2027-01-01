# Lean 定理與實作測試的對照

> 狀態：現行（2026-12-15）。守門：`packages/backend/src/test/guards/leanTraceability.guard.test.ts`。
> 涵蓋：formal/lean/proofs.txt, packages/backend/src/test/replayModel.lean.test.ts, packages/backend/src/test/stampedPartialTheorems.test.ts, packages/backend/src/test/guards/leanTraceability.guard.test.ts

Lean 證的是**模型**（[README](README.md)）；產品的合併核心與重播引擎有沒有照模型做，要靠測試在**實作**上檢查同一個性質。這份表兩個方向都列：

1. `proofs.txt` 的每一條定理 → 在實作（`spine/stampedMerge` 的純函式，或資料庫）上檢查同一個性質的測試；沒有的寫「未涵蓋：原因」。
2. 合併核心一帶的每一個隨機或窮舉測試 → 它斷言的性質對應哪條定理；模型裡沒有的寫「模型沒有：模型缺什麼」。

寫法（守門照這個讀）：

- 測試寫成 `` `檔案 › 片段` ``：檔案相對於 `packages/backend/src/test/`，片段是那個測試名稱裡的一段字，必須出現在檔案的程式碼裡（不算註解）。
  資料驅動的名稱（`隨機 ${RUNS} 組：${name}`）用表裡那一列的字（`改名、亂序與只送一部分`）。只寫檔案時指整個檔。
- 定理寫成 `` `Onden.名稱` ``，必須在 `proofs.txt` 裡。
- 一格可以同時有測試（或定理）與一句說明；只有說明、沒有任何測試的定理算「未涵蓋」，只有「模型沒有」的測試算「模型沒有」。
- 參考模型（`helpers/permanentDeleteRef`，提案第 2.11 節逐字翻成 TypeScript）**不是**實作：它的測試列在第二張表，但不算第一張表的涵蓋。

「合併核心一帶的隨機或窮舉測試」由守門自己找（規則寫在守門檔頭）：`src/test` 底下檔名有 `stamp`、在 `permanentDeleteRef/` 裡、或用到合併核心或它的模擬器（`spine/stampedMerge/`、`helpers/stampedSim/`、`helpers/permanentDeleteRef/`、`helpers/syncSim/`、`helpers/leanDifferential`、`helpers/stampedDbVsModel`）的測試檔，
其中用了 fast-check、種子亂數（`distSim/rng`）、窮舉器（`stampedSim/exhaustive`、`permanentDeleteRef/explore`）或模擬器的產生器的。新加這樣的測試檔而沒列在第二張表，守門會紅。

統計（守門核對）：定理 107 條：實作端有測試 73 條、未涵蓋 34 條。性質測試 46 個：對應到定理 27 個、模型沒有 19 個。

## 定理 → 實作端的測試

| 定理 | 實作端的測試 | 說明 |
| --- | --- | --- |
| `Onden.merge_comm` | `stampedLifeAlgebra.test.ts › commutative`、`stampedMergeAlgebra.test.ts › every order, a repeat, and any grouping`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達`、`stampedBundle.integration.test.ts › delivering B to A before A to B gives the same end state` | 純函式在走得到的狀態上兩兩比；資料庫上兩種送達順序 |
| `Onden.merge_idem` | `stampedLifeAlgebra.test.ts › idempotent`、`stampedMergeAlgebra.test.ts › any order of two states, a state with itself`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達` | |
| `Onden.merge_idem_reachable` | `stampedLifeAlgebra.test.ts › idempotent`、`stampedBundle.integration.test.ts › taking a bundle again changes nothing` | 窮舉走到的每一個狀態；資料庫上同一包收兩次 |
| `Onden.merge_assoc` | `stampedMergeAlgebra.test.ts › every order and grouping of three nodes`、`stampedLifeAlgebra.test.ts › associative` | |
| `Onden.merge_assoc_reachable` | `stampedLifeAlgebra.test.ts › associative`、`stampedMergeFindings.test.ts › merge(merge(a, b), c) is merge(a, merge(b, c))` | |
| `Onden.step_inflates` | `stampedLifeAlgebra.test.ts › every local change only grows the state`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達` | 後者也檢查收件那一步 |
| `Onden.convergence` | `stampedMergeSim.test.ts › uniform mix of every kind of change`、`stampedMergeSim.test.ts › heavy loss and duplication`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達`、`stampedBundle.integration.test.ts › a third node that only exchanges with the first (star)`、`stampedSawExactness.test.ts › 每一步核對`、`stampedDbVsModel.integration.test.ts`、`stampedOtherGenerationsOrder.integration.test.ts › a note made again here` | 模擬器的網路會丟包、重送、延遲、重排；資料庫上三台星狀交換；存法（#2767）：收到同一批的兩台，存的樣子也相同：純函式存的一列（頭與順序）逐字相同；資料庫上兩台模型相同的列，標記列與頭逐欄相同（每一步）；每台 `storeUnit(readUnit(u))` 不改資料庫 |
| `Onden.convergence_after_exchange` | `stampedBundle.integration.test.ts › after both wrote without exchanging: the same rows, stamps and heads`、`stampedSawThreeNodes.integration.test.ts › the same stamps and heads with the same saw on all three` | 資料庫上兩台互送一次之後相同；存法（#2767）：收到同一批的兩台，存的樣子也相同：交換之後每台的標記列與頭逐欄相同（含 `kept_value`、`valueless`、`parts`、代數），每台存的樣子是讀到的狀態的函數 |
| `Onden.inv_reachable` | 未涵蓋：證明用的不變條件，講的是模型裡才有的「宇宙」與「每台收到過的」（號碼沒出現過、看過是遞移的、`closed`、`together`）；實作沒有這兩樣東西。其中「每台的狀態＝它收到過的合起來」由 `partial_inv_reachable` 那一列的測試檢查 | |
| `Onden.old_gen_not_head` | `stampedRowsVsStore.test.ts › a write of generation 1 the deleter had not seen: neither shows it, both keep it`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達` | |
| `Onden.seen_is_gone` | `stampedRowsVsStore.test.ts › control: a delete that had seen the write ends it, in both`、`stampedPartialTheorems.test.ts › 兩個欄位、整份送達` | |
| `Onden.seen_stays_gone` | `stampedPartialTheorems.test.ts › 兩個欄位、整份送達` | 每一步都查：這一台曾經知道刪的人看過的格，之後不在任何檢視 |
| `Onden.unseen_is_rescued` | `stampedLife.test.ts › the late edits are the rescue list on both nodes`、`stampedRowsVsStore.test.ts › a write of generation 1 the deleter had not seen` | |
| `Onden.received_unseen_is_rescued` | `stampedPartialTheorems.test.ts › 兩個欄位、整份送達`、`stampedExhaustive.test.ts › no interleaving fails: every write is a head of its generation, rescued`、`stampedHangingRescueUnheld.integration.test.ts › shape 1: A value, A → B, A value again, B purges` | 窮舉與資料庫上的最短歷史 |
| `Onden.alive_after_dead` | `stampedPartialTheorems.test.ts › 兩個欄位、整份送達`、`stampedLife.test.ts › one node, five actions` | |
| `Onden.no_resurrection` | `stampedPartialTheorems.test.ts › 兩個欄位、整份送達`、`stampedLife.test.ts › both made generation 1: life 2 after the exchange` | |
| `Onden.receive_uncompacted` | 未涵蓋：產品還沒有壓實（提案第 2.12 節；實作的純函式與資料庫都沒有 `drop`／`compact`）。參考模型的性質 7 在 `permanentDeleteRef/compaction.test.ts`（模型對模型） | |
| `Onden.receive_uncompacted_view` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.creceive_idem` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.creceive_represents` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.dismissDead_reachable` | 未涵蓋：壓實的前提（整份送達下的不變條件），產品還沒有壓實 | |
| `Onden.creceive_exact` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.goodFrontier_future` | 未涵蓋：壓實的前提（好邊界在將來仍是好邊界）；中心算 `F` 的程式還沒有 | |
| `Onden.compact_then_receive` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.creceive_comm` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.creceive_assoc` | 未涵蓋：同上，產品還沒有壓實 | |
| `Onden.acked_mono` | 未涵蓋：確認單調；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_pstep` | 未涵蓋：確認單調（一步）；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_pfuture` | 未涵蓋：確認單調（多步）；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_max` | 未涵蓋：確認是最大的收齊號碼；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_received` | 未涵蓋：確認不超過真的收齊的；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_lt_next` | 未涵蓋：確認只涵蓋已發出的號碼；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acked_stableFor` | 未涵蓋：一台自己的確認對它自己穩定；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.stableFor_of_acked` | 未涵蓋：確認推出對這一台穩定（格子按身分認）；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.ackFrontier_good` | 未涵蓋：報告取最小值是好邊界；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acks_compact_then_receive` | 未涵蓋：確認接上 7b；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.acks_creceive_comm` | 未涵蓋：確認接上 7c 交換；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.goodFrontier_join` | 未涵蓋：已知裝置加入；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.goodFrontier_sub` | 未涵蓋：已知裝置移除；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.unsafe_ack_breaks_compaction` | 未涵蓋：收到任一份就算的確認的反例；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.drop_by_bare_keeps_value` | 未涵蓋：`drop` 按身分認的反例；產品還沒有確認（`acked`）與壓實（第 7 批）。參考模型的 `ackedOf`、`drop` 在 `permanentDeleteRef/` 的測試（模型對模型） | |
| `Onden.Counterexample.original_dismiss_not_assoc` | `stampedLife.test.ts › first case (PR #2335)`、`stampedExhaustivePlanted.test.ts › first case, with a set-aside that records only the chosen cell` | 實作照修正版：同一情境每一種分組都一樣；植入初稿的按掉就紅 |
| `Onden.partial_inv_reachable` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | 每組結尾：每一台收到過的元素換一種先後、一個一個重新合起來，等於它的狀態（`Core.st`） |
| `Onden.reachable_preachable` | 未涵蓋：講兩個模型之間的關係（整份送達是部分送達的特例），實作沒有對應的東西 | |
| `Onden.partial_merge_assoc` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | |
| `Onden.partial_merge_idem` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | |
| `Onden.partial_step_inflates` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | |
| `Onden.partial_convergence` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分`、`stampedExhaustive.test.ts › no step of any interleaving fails`、`leanModel.lean.test.ts › 兩個欄位、亂序與只送一部分`、`stampedSawExactness.test.ts › 每一步核對` | `stampedExhaustive.test.ts` 窮舉「一個改動的每一格各自送」；存法（#2767）：收到同一批的兩台，存的樣子也相同：部分送達下收到同一組元素的兩台，純函式存的一列逐字相同（Lean 對拍的第 4 條） |
| `Onden.seen2_is_gone` | 未涵蓋：單列產生器沒有模擬另一端的代數與刪除 | |
| `Onden.valued_wins` | `leanModel.lean.test.ts › 有值勝過無值` | 比對兩種到達順序 |
| `Onden.cleared_is_ordinary` | `leanModel.lean.test.ts › 清空的格照原樣送` | 清空也參與欄位衝突 |
| `Onden.kept_is_step` | 未涵蓋：是否為合法模型步驟是 Lean 內部性質，實作只比對送達結果 | |
| `Onden.Counterexample.Parent2357.parent_gen_converges` | 未涵蓋：單列對拍沒有父子兩列的代數 | |
| `Onden.ParagraphMerge.same_inputs_same_answer` | `noteMergeStretch.test.ts › the answer does not depend on how fast the machine is` | 配對當成輸入；這條只說模型裡沒有時鐘、亂數、身分 |
| `Onden.ParagraphMerge.cutAsHeld_covers` | `leanParagraphMerge.lean.test.ts › 切段與結果`、`noteMergeStretch.test.ts › a paragraph one side replaced does not come back with nothing asked` | 對拍逐組比切出來的小段 |
| `Onden.ParagraphMerge.cutPieces_covers` | `leanParagraphMerge.lean.test.ts › 切段與結果`、`noteMergeStretch.test.ts › a paragraph one side replaced does not come back with nothing asked` |  |
| `Onden.ParagraphMerge.groupAll_covers` | `leanParagraphMerge.lean.test.ts › 切段與結果` | `bound` 黏哪幾個照抄實作的給模型，黏完的小段逐組比 |
| `Onden.ParagraphMerge.by_count_loses_cover` | `noteMergeStretch.test.ts › a paragraph one side replaced does not come back with nothing asked` | 舊寫法的反例；把實作改回只比段數，對拍也會紅（切段不同） |
| `Onden.ParagraphMerge.tiled_keeps_piece` | `noteMergeStretch.test.ts › a paragraph one side replaced does not come back with nothing asked`、`leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.written_is_shown_or_offered` | `leanParagraphMerge.lean.test.ts › 切段與結果` | 對拍逐組比內文與給人選的版本 |
| `Onden.ParagraphMerge.clean_shows_all_written` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.clean_follows_every_side` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.every_replacement_is_answered` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.shown_no_more_than_written` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.asked_keeps_every_paragraph` | `leanParagraphMerge.lean.test.ts › 刪掉的段落又出現就改成問人（固定例子）`、`leanParagraphMerge.lean.test.ts › 切段與結果` | 對拍比拿掉後的內文與選項 |
| `Onden.ParagraphMerge.asked_adds_nothing` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.asked_is_never_clean` | `leanParagraphMerge.lean.test.ts › 刪掉的段落又出現就改成問人（固定例子）`、`leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.asked_step_is_reached` | `leanParagraphMerge.lean.test.ts › 刪掉的段落又出現就改成問人（固定例子）` | 模型上的例子；實作上的同一類是固定例子那兩組 |
| `Onden.ParagraphMerge.lineUp_keeps` | `leanParagraphMerge.lean.test.ts › 切段與結果` | 對拍逐組比中間的配對；`lineUp` 配上哪幾對照抄實作的給模型 |
| `Onden.ParagraphMerge.cutOff_keeps` | `leanParagraphMerge.lean.test.ts › 切段與結果` | `cutAtShared`：比中間的配對 |
| `Onden.ParagraphMerge.cutAsHeld_noPair` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.pairing_is_given` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.pairing_rebuilds` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.any_guess_keeps_words` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.any_guess_clean_shows_all` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.any_guess_copies_nothing` | `leanParagraphMerge.lean.test.ts › 切段與結果` |  |
| `Onden.ParagraphMerge.agreed_keeps_words` | `leanParagraphMerge.lean.test.ts › 切段與結果` | 收不收的兩道檢查每 8 組和實作比一次 |
| `Onden.ParagraphMerge.agreed_adds_no_words` | `leanParagraphMerge.lean.test.ts › 切段與結果` | 同上 |
| `Onden.Counterexample.Parent2357.fk_empty_diverges` | 未涵蓋：單列對拍沒有植入外鍵清空的舊規則 | |
| `Onden.partial_seen_stays_gone` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | |
| `Onden.partial_received_unseen_is_rescued` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分`、`stampedExhaustive.test.ts › no step of any interleaving fails: no node's view loses a write`、`stampedSawExactness.test.ts › 固定：只送一部分，b 先收到`、`stampedRowsVsStore.test.ts › partial delivery (issue #2212)` | |
| `Onden.partial_no_resurrection` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分` | 建立目前這一代的那一台，建立時的代數正好少一 |
| `Onden.no_resurrection_here_fails` | `stampedPartialTheorems.test.ts › no_resurrection_here_fails 的情境` | 同一個情境在實作上：b 看到第 2 代存在，握有的生命事件只有重建 |
| `Onden.partial_received_newer_is_pending` | `stampedPartialTheorems.test.ts › 兩個欄位、改名、亂序與只送一部分`、`stampedSawExactness.test.ts › 固定：只送一部分，b 先收到` | |
| `Onden.pending_reachable` | `stampedSawExactness.test.ts › 固定：只送一部分，b 先收到`、`stampedLife.test.ts › a creation lost: n1 gets n0's title edit before n0's creation` | |
| `Onden.complete_iff` | `stampedLife.test.ts › a node tells from what it was handed alone whether it holds a write whole` | 實作的 `wholeDots`（`parts.ts`） |
| `Onden.complete_example` | `stampedLife.test.ts › a rename only with both cells` | |
| `Onden.pick_is_part` | 未涵蓋：講的是 Lean 執行檔本身（差分測試的「只送一部分」是 `PStep.part` 的一步）；實作沒有對應，`leanModel.lean.test.ts` 靠它 | |
| `Onden.dedup_same` | 未涵蓋：講的是 Lean 執行檔的去重；實作沒有對應（`leanModel.lean.test.ts` 的「來回整份送 30 次」守它的速度） | |
| `Onden.Counterexample.DotSeen.dot_seen_loses_unseen` | `stampedLife.test.ts › fourth: a delete that held the slug cell of a rename`、`stampedExhaustivePlanted.test.ts › fourth case, with a delete's`、`leanModel.lean.test.ts › 反例對照` | 實作照現行寫法留住標題；植入舊寫法就紅 |
| `Onden.ParagraphMerge.any_guess_keeps_held` | `leanParagraphMerge.lean.test.ts › 切段與結果` | 對拍逐組比內文 |
| `Onden.ParagraphMerge.read_side_places_every_paragraph` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 逐組比每一邊讀出來的樣子 |
| `Onden.ParagraphMerge.read_side_moved_in_sequence` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` |  |
| `Onden.ParagraphMerge.laid_out_rearranges` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 比 `composeMoved` 拿去合併的各邊 |
| `Onden.ParagraphMerge.edit_follows_paragraph` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` |  |
| `Onden.ParagraphMerge.order_list_holds_each_once` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 比重排的底稿 |
| `Onden.ParagraphMerge.moved_order_holds_each_once` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` |  |
| `Onden.ParagraphMerge.read_sides_order` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` |  |
| `Onden.ParagraphMerge.order_follows_every_mover` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 排不出順序時實作也沒合 |
| `Onden.ParagraphMerge.same_sides_same_order` | `leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 模型收到的版本倒過來給 |
| `Onden.ParagraphMerge.later_move_stands` | `leanMovedParagraphs.lean.test.ts › 兩邊搬同一段、併段撞上搬移`、`leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` |  |
| `Onden.ParagraphMerge.join_undone_only` | `leanMovedParagraphs.lean.test.ts › 兩邊搬同一段、併段撞上搬移`、`leanMovedParagraphs.lean.test.ts › 隨機的底稿與版本：併段拆法` | 比 `moveBeatsJoin` 拆出來的段落 |
| `Onden.ParagraphMerge.moved_keeps_words` | 未涵蓋：它接的是兩半（重排的對拍、段落合併的對拍），沒有一個測試直接檢查合起來的性質 |  |
| `Onden.Replay.every_char_once` | `replayModel.lean.test.ts › each typed character nobody deleted is in the text exactly once` | 產品的 `mergeInOrder`，每個打過的字都不同，數結果裡的字 |
| `Onden.Replay.in_text_iff_not_deleted` | `replayModel.lean.test.ts › each typed character nobody deleted is in the text exactly once` | 同上 |
| `Onden.Replay.deleted_stays` | `replayModel.lean.test.ts › each typed character nobody deleted is in the text exactly once` | 含兩人刪同一個字 |
| `Onden.Replay.same_base_same_text` | `replayModel.lean.test.ts › random histories, several causal orders` | 產品與模型各算幾種先後；也涵蓋沒有證明的分岔歷史 |

## 合併核心的性質測試 → 定理

| 測試 | 斷言的性質 | 對應的定理 |
| --- | --- | --- |
| `leanModel.lean.test.ts` | Lean 執行檔、參考模型、實作三方每一台的檢視相同（整份送達、亂序與只送一部分、改名）；收到同一組元素的兩台，實作存的一列（頭與順序）逐字相同 | `Onden.pick_is_part`、`Onden.dedup_same`、`Onden.partial_inv_reachable`、`Onden.Counterexample.DotSeen.dot_seen_loses_unseen`；三方檢視相同，所以部分送達版定理 1–6 對執行檔走過的狀態成立，也對實作的檢視成立 |
| `stampedPartialTheorems.test.ts` | Partial.lean 定理 1–6 的結論直接在實作上（每一步、每組結尾），含負向對照 | `Onden.partial_merge_assoc`、`Onden.partial_merge_idem`、`Onden.partial_step_inflates`、`Onden.partial_convergence`、`Onden.partial_inv_reachable`、`Onden.partial_seen_stays_gone`、`Onden.partial_received_unseen_is_rescued`、`Onden.partial_received_newer_is_pending`、`Onden.partial_no_resurrection`、`Onden.no_resurrection_here_fails`、`Onden.old_gen_not_head`、`Onden.merge_comm` |
| `stampedSawExactness.test.ts` | 實作「每個來源一個最大序號」的 `saw`、刪除的 `seen`、按掉的 `items` 展開後＝模型的點集合；每一步檢視相同；收到同一組元素的兩台，存的一列逐字相同 | `Onden.partial_convergence`、`Onden.convergence`、`Onden.partial_received_newer_is_pending`、`Onden.pending_reachable`、`Onden.partial_received_unseen_is_rescued`；模型沒有：`saw` 的存法（模型用集合，等價靠這個測試） |
| `stampedLifeAlgebra.test.ts` | 窮舉走到的每個狀態上：冪等、交換、結合、本機操作只長不縮 | `Onden.merge_idem_reachable`、`Onden.merge_comm`、`Onden.merge_assoc_reachable`、`Onden.step_inflates` |
| `stampedMerge.test.ts` | 合併之後的跨列規則（同名、專注紀錄、搬成圈、空間、垃圾桶、任務雙胞）在隨機的列上：讀入順序不影響結果，且各自的保證成立 | 模型沒有：跨列的規則（模型只合併一列的格子） |
| `stampedMergeAlgebra.test.ts` | 一個 unit 的寫入任何順序、重複、分組都一樣；資料庫的列合併（`rows.ts`）也一樣 | `Onden.merge_comm`、`Onden.merge_assoc`、`Onden.merge_idem` |
| `stampedMergeFindings.test.ts` | 重建之後沒建立的欄位的寫入進救回；三份狀態的結合律 | `Onden.merge_assoc_reachable`、`Onden.received_unseen_is_rescued` |
| `stampedExhaustive.test.ts` | 窮舉一則筆記的每一種交錯（含每一格各自送）：沒有默默不見、不復活、收斂；另一半是樹 | `Onden.received_unseen_is_rescued`、`Onden.partial_received_unseen_is_rescued`、`Onden.convergence`、`Onden.partial_convergence`、`Onden.no_resurrection`；模型沒有：樹（父子、空間、垃圾桶、迴圈）與跨列的關係 |
| `stampedExhaustivePlanted.test.ts` | 負向對照：植入提案的舊規則，窮舉會紅 | `Onden.Counterexample.original_dismiss_not_assoc`、`Onden.Counterexample.DotSeen.dot_seen_loses_unseen`、`Onden.complete_iff` |
| `stampedLife.test.ts` | 提案第 6.4、6.6 節的固定情境，每一種到達順序與分組；`parts` 與收齊 | `Onden.Counterexample.original_dismiss_not_assoc`、`Onden.Counterexample.DotSeen.dot_seen_loses_unseen`、`Onden.complete_iff`、`Onden.complete_example`、`Onden.pending_reachable`、`Onden.unseen_is_rescued`、`Onden.alive_after_dead` |
| `stampedRowsVsStore.test.ts` | 資料庫的列合併列出的舊一代寫入＝純函式的救回；含只送一部分 | `Onden.old_gen_not_head`、`Onden.seen_is_gone`、`Onden.unseen_is_rescued`、`Onden.partial_received_unseen_is_rescued` |
| `stampedRows.test.ts` | 資料庫的列合併（`rows.ts`）和純函式的合併顯示一樣 | 模型沒有：資料庫的存法（建立的值放在列上、`valueless`、NULL） |
| `stampedCoreAnchors.test.ts` | 一列刪掉後又建立時，只有刪除沒看過的寫入留下（`remadeOverDelete.ts`） | 模型沒有：段落標記與換了筆記的同一個鍵 |
| `stampedCoreBody.test.ts` | 另一台送來的段落標記，任何寫法正確的都收、讀回來一樣（`anchorUnit.ts`） | 模型沒有：段落標記單位的文字格式 |
| `stampedMergeSim.test.ts` | 會丟包、重送、重排的網路上隨機改動，送完之後每台相同；時鐘偏差 | `Onden.convergence`；模型沒有：時鐘與延後收件（模型沒有時鐘） |
| `stampedMergePlanted.test.ts` | 植入已知 bug，模擬器的檢查要抓得到 | 模型沒有：這是模擬器檢查本身的負向對照（植入在純函式），不是合併的性質 |
| `mergeCrossFieldSim.test.ts` | 一列的幾個欄位之間、列與列之間的關係（父子與空間、垃圾桶、迴圈） | 模型沒有：跨欄位、跨列的關係（模型只有一列，欄位彼此獨立） |
| `stampedFurthest.test.ts` | 只往前的欄位顯示最遠的頭；兩種順序合併相同 | `Onden.merge_comm`；模型沒有：顯示哪一個頭（模型沒有時鐘與排序，只比頭的集合） |
| `stampedLaterWins.test.ts` | 後寫贏的表只留一個頭；任何順序都收斂 | `Onden.convergence`；模型沒有：後寫贏的顯示規則（模型留下每一個頭） |
| `stampedWrittenWins.test.ts` | 貼紙：寫出來的值贏過建立帶來的值；任何順序、收幾次都收斂到寫入集合決定的結果 | `Onden.convergence`；模型沒有：寫出來的值優先的顯示規則（模型留下每一個頭） |
| `stampedBundle.integration.test.ts` | 兩個資料庫互送修改包：相同、收兩次不變、順序無關、星狀；拒收的情況 | `Onden.convergence_after_exchange`、`Onden.merge_idem_reachable`、`Onden.merge_comm`、`Onden.convergence`；模型沒有：資料庫落地、時鐘、缺號與拒收 |
| `stampedInbox.integration.test.ts` | 分段收包、中途被殺掉，下次啟動結果和一次收完相同 | 模型沒有：分段收件與中途當掉（傳輸的原子性與存活） |
| `stampedSawThreeNodes.integration.test.ts` | 三個資料庫隨機寫、隨機兩兩交換，結尾每台的標記與 `saw` 相同 | `Onden.convergence_after_exchange`；模型沒有：外鍵清空的欄位、資料庫落地 |
| `saveKeepsUndecidedVersion.integration.test.ts` | 一次存檔只結束字在畫面上的版本（migration 325）：三台真路由隨機存檔與交換，打過的字都還在某個版本裡、各台相同 | 模型沒有：Lean 的寫入看過它那台握有的全部；留下某個頭、把它重寫成新的一筆（`saw` 只取代舊的自己）是產品的存檔規則，合併本身的交換、結合由隨機歷史檢查；定理的前提 `sawTrans` 在改名重寫時照字面不成立（`saw` 蓋到舊名字、沒帶上那個版本看過的），所以這裡不引用 `Onden.convergence_after_exchange`，打開 Eg-walker 前要處理 |
| `stampedHangingRescueUnheld.integration.test.ts` | 掛在筆記上的列（值、卡片位置），刪的人沒握有的進救回（資料庫逐步對模型） | `Onden.received_unseen_is_rescued`；模型沒有：子列放在別的表（模型把子列當成父列的欄位） |
| `stampedKeptOtherGeneration.integration.test.ts` | 寫入佔用單位的標記列時，上一代沒被結束的寫入仍在（移除後再設值、換空間；固定步驟，資料庫逐步對模型） | `Onden.received_unseen_is_rescued`；模型沒有：標記列與頭的分工（模型只有寫入的集合） |
| `stampedTouchRescueUnheld.integration.test.ts` | 「碰過」（後寫贏）刪的人沒握有的進救回 | `Onden.received_unseen_is_rescued`；模型沒有：後寫贏的欄位在資料庫只存一個 |
| `properties/attachmentTwoNodes.property.integration.test.ts` | 一台刪到底時沒收到的寫入所指的附件進救回清單、有檔的那台留著；其他被刪筆記的附件兩台都清掉 | `Onden.received_unseen_is_rescued`；模型沒有：附件檔案和它們的傳送 |
| `stampedDbVsModel.integration.test.ts` | 三台資料庫隨機寫與交換，每一步資料庫＝純函式；兩台模型相同的列，資料庫存的標記列與頭逐欄相同；結尾每台 `storeUnit(readUnit(u))` 不改資料庫 | `Onden.convergence`（在存法上：同一狀態同一存法）；模型沒有：資料庫落地（比的是資料庫與實作的純函式；純函式與 Lean 的對照是 `leanModel.lean.test.ts`） |
| `stampedDbVsModelExhaustive.integration.test.ts` | 同上，兩台、一則筆記的每一段短歷史 | `Onden.convergence`（在存法上，同上）；模型沒有：資料庫落地（同上） |
| `snapshotBrought.integration.test.ts` | 從快照加入之後握有的和來源完全相同、之後的交換收斂 | `Onden.convergence_after_exchange`；模型沒有：快照與加入（傳輸） |
| `syncSimulator.integration.test.ts` | 三台經 HTTP 同步，離線線上交錯，打的字不丟、最後相同 | 模型沒有：HTTP 同步協定、內文的文字合併、離線佇列（模型的值是不透明的） |
| `syncSimulatorMembers.integration.test.ts` | 同上，加上成員與權限 | 模型沒有：權限與成員 |
| `assertAllRuns.test.ts` | 模擬器的執行包裝：時間上限截斷時會紅並報出跑了幾輪，真的失敗仍帶反例 | 模型沒有：這是模擬器執行方式本身的檢查，不是合併的性質 |
| `properties/anchorMerge.property.test.ts` | 內文的錨點合併：任何順序、重複都一樣 | 模型沒有：內文與錨點（模型的值是不透明的） |
| `noteMerge.test.ts` | 段落合併與開關關閉時和原本一樣（隨機） | 模型沒有：內文與段落（模型的值是不透明的） |
| `noteMergeChaos.integration.test.ts` | 段落合併打開時：舊文字存檔、刪段落、重送、收到一半中斷後，各節點同一份文字、送出的文字都在歷史（隨機） | 模型沒有：內文與段落 |
| `properties/anchorPath.property.test.ts` | 錨點的狀態不取決於文字走過的路 | 模型沒有：內文與錨點 |
| `properties/genesisStamps.property.integration.test.ts` | 補標記的 migration：每個單位都有標記、跑兩次不變 | 模型沒有：資料庫的標記表與 migration |
| `properties/personalStamps.property.integration.test.ts` | 個人資料的寫入：標記表與資料同步 | 模型沒有：資料庫的標記表 |
| `properties/stampedSnapshot.property.integration.test.ts` | 快照複製到新資料庫，摘要相同 | 模型沒有：快照（傳輸與資料庫落地） |
| `properties/stampsRouteWrites.property.integration.test.ts` | 經 API 的寫入：寫了就有標記、刪了就有墓碑 | 模型沒有：資料庫的標記表 |
| `properties/stampsS3.property.integration.test.ts` | S3 單位的標記與結構紀錄 | 模型沒有：資料庫的標記表與結構紀錄 |
| `permanentDeleteRef/exhaustive.test.ts` | 參考模型自己的性質 1–6，小大小窮舉（含只送一部分）；負向對照 | `Onden.merge_comm`、`Onden.merge_assoc`、`Onden.merge_idem`、`Onden.step_inflates`、`Onden.convergence`、`Onden.old_gen_not_head`、`Onden.seen_is_gone`、`Onden.unseen_is_rescued`、`Onden.no_resurrection`、`Onden.partial_convergence`、`Onden.Counterexample.DotSeen.dot_seen_loses_unseen`、`Onden.Counterexample.original_dismiss_not_assoc`（參考模型，不是實作） |
| `permanentDeleteRef/compaction.test.ts` | 參考模型自己的性質 7（含只送一部分、收齊才算） | `Onden.receive_uncompacted`、`Onden.compact_then_receive`、`Onden.creceive_comm`、`Onden.creceive_assoc`、`Onden.creceive_idem`（參考模型，不是實作；Lean 的 7 只在整份送達下證） |
| `permanentDeleteRef/scenarios.test.ts` | 提案第 6.4、6.6 節的固定情境（參考模型），每一種到達順序與分組 | `Onden.Counterexample.original_dismiss_not_assoc`、`Onden.Counterexample.DotSeen.dot_seen_loses_unseen`、`Onden.pending_reachable`、`Onden.compact_then_receive`（參考模型，不是實作） |
