# 去重趨勢（每週一列）

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：無（每週追加一列的量測紀錄）

每週去重任務量一次，只追加不改舊列。

| 欄位 | 意思 |
| --- | --- |
| 日期 | UTC 日期 |
| 逐字重複 | `npm run dup:check`：組數／行數 |
| 同名匯出 | `npm run dup:names`：名稱數 |
| 近似重複 | `npm run dup:near:check`：組數 |
| allowlist | `scripts/allowlist-baseline.json` 所有規則的違規總次數（嚴格模式，應為 0） |
| dup-b* 例外 | 各套件 `dup-b*-*.guard.test.ts` 例外清單項目數（首次未統計） |

| 日期 | 逐字重複 | 同名匯出 | 近似重複 | allowlist | dup-b* 例外 |
| --- | --- | --- | --- | --- | --- |
| 2026-11-01（收斂前） | 19 組／204 行 | 37 | 24 | 0 | 未統計 |
| 2026-11-01（收斂後） | 18 組／189 行 | 37 | 22 | 0 | 未統計 |
| 2026-11-08 | 14 組／116 行（週初 16 組／136 行） | 35 | 20（週初 21） | 0（be-raw-sql 971／fe-app-store-reach 350 為只減不增的逐檔計數規則，未計入） | 24（`ratchet:list` 標記行數） |
| 2026-11-15 | 14 組／115 行 | 35 | 10（週初 14） | 0（be-raw-sql 904／fe-app-store-reach 174 等為只減不增的逐檔計數規則，未計入） | 23（`ratchet:list` 標記行數） |
| 2026-11-29 | 11 組／92 行（週初 13 組／106 行） | 4（週初 4；本週起腳本輸出名稱數） | 7（週初 10） | 4221（be-raw-sql 882／fe-app-store-reach 173 之外，其餘為 `fe-css-*`、`fe-icon-size`、`fe-store-inline-selector` 的逐檔計數規則，基準內非零） | 23（`ratchet:list` 標記行數） |
| 2026-12-06 | 9 組／74 行（週初 11 組／89 行） | 4（週初 4） | 7（週初 7） | 1299（be-raw-sql 773／fe-app-store-reach 173 之外，其餘為 `fe-css-*`、`fe-store-inline-selector` 的逐檔計數規則，基準內非零；比 11-29 的 4221 少） | 22（`ratchet:list` 標記行數） |
| 2026-12-13 | 6 組／45 行（週初 8 組／66 行） | 4（週初 4） | 6（週初 6；基準原為 7） | 1391（週初 1393；be-raw-sql 763／fe-app-store-reach 172 為逐檔計數規則，其餘為 `fe-css-*`、`fe-ts-*`、`fe-store-inline-selector`；總數口徑為基準檔全部項目加總，與 12-06 列的算法可能不同） | 23（`ratchet:list` 標記行數） |
| 2026-12-20 | 4 組／33 行（週初 6 組／45 行） | 0（週初 0） | 0（週初 0） | 1330（be-raw-sql 584／fe-app-store-reach 171 為逐檔計數規則，其餘為 `fe-css-*`、`fe-ts-*`、`fe-set-state-in-effect`、`fe-store-inline-selector`；口徑同 12-13） | 23（`ratchet:list` 標記行數） |
| 2026-12-27 | 2 組／16 行（週初 4 組／30 行） | 0（週初 0） | 0（週初 0） | 1030（週初 1061；be-raw-sql 約 580／fe-app-store-reach 4，其餘為 `fe-css-*`、`fe-ts-*`、`fe-set-state-in-effect`、`fe-store-inline-selector`；口徑同 12-13；本週降幅主要來自 `allowlist:baseline` 追上 main 上先前的收斂） | 23（`ratchet:list` 標記行數） |

2026-11-15 收掉：頁面文字框／圖片的編碼、合併、衝突復原（`jsonMerge.ts` 的 `*PagedItems`）；API 錯誤碼判斷（`hasApiErrorCode`）；墨水 undo／redo 的收尾步驟。

2026-11-29 收掉：IndexedDB 快照寫入的交易外殼（`runSnapshotTx`）；AI 建議接受／拒絕（`decideItems`）；筆記套用／移除標籤路由（`tagMembershipRoute`）；複習設定 PUT／PATCH（`writeSettings`）。

2026-12-06 收掉：新建檢視的寫入（`insertNewView`，筆記與標籤檢視共用）；標籤功能寫入的「管理員＋看得到＋鎖標籤」開頭（`lockTagAsAdmin`）。

2026-12-13 收掉：標籤「誰直接或間接延伸它」的搜尋（前後端各一份 → `@onden/markdown/contract` 的 `tagIdsExtending`）；復原節點刪除／重現前的目標節點查詢（`findRestoreTarget`）。

2026-12-20 收掉：新任務欄位在請求與本機列的兩份展開（`rowFields` 改以 `bodyFields` 為底）；RSS 文章路由的開頭（`gateItemOfPath`）。

2026-12-27 收掉：收件匣衝突項目的標題列（筆記名、欄位、時間，前後兩份 → `ConflictItemHead`）；筆記面板的屬性寫入處理器型別（三份 → `AttrWriteHandlers`）。
