# 共編第二期：別人的修改看角色、即時與非同步同一個引擎、手機主持、權限只用空間、畫面

> 狀態：現行（2026-12-29）
> 主題：共編
> 驗證：無（尚未實作）
> 涵蓋：無（尚未實作）

何時讀：要做共編、即時工作階段、人的建議、授權（看／建議／編輯）、作者顏色或在線標示之前；要改下面「舊文件盤點」裡任何一份之前。
這份是「共編」這個主題唯一的現行文件；其他文件寫的和這裡不同時，以這裡為準（文件守門：[docs-freshness.md](../agents/docs-freshness.md) 的「主題」）。

## 背景

擁有者 2026-12-07～08 定了「共編第二期」五題（issue #2509）。下面五節照擁有者的意思寫，不加不改；每一點連回仍然有效的舊決定。
這份只是決定，**五項都還沒有照這裡寫的做出來**（程式裡另有一個方向不同、預設關閉的實驗，見第 2 節的「現況」）。

## 1. 別人的修改看角色（擁有者選 C）

- 編輯者直接改；建議者只能建議；擁有者在陌生電腦上的臨時工作階段直接改；AI 只能建議。
> （2026-12-29 起，業主：「同意直接寫，三點一起排進去／然後安全的話／可以考慮加入auto模式」，[#3863](https://github.com/oandy-rgb/Onden/issues/3863)）第 1 題的「AI 只能建議」改了：AI 在每個空間各自是只能看、建議（預設）或**直接寫**，由 `mutate()` 依被寫的筆記所在的空間決定。「自動」模式還沒做。
- 這**不是新機制**。它沿用 2026-10-22 的統一角色（只有擁有者與成員、依空間設權限、AI 也是成員：[身分只有擁有者與成員](identity-owner-member.md)），
  以及 `actors.write_mode`（suggest｜apply），由 `mutate()` 強制（[AI 協作決定](../agents/decisions-ai-collaboration.md)「誰只能提建議」）。
  今天這個強制只看 `actor.type === 'agent'`，之後擴大到所有成員。
  - 今天的程式：`mutate()` 在鎖內重讀操作者之後呼叫 `assertWriteModeAllows`（`packages/backend/src/spine/mutate.ts:285-292`）；
    它對不是 agent 的操作者直接放行（`packages/backend/src/spine/toolScope.ts:56-57`），suggest 模式只准寫 `AI_SUGGESTION_CREATED`（`packages/backend/src/spine/toolScope.ts:52`）。
    工作階段的 suggest 蓋過角色的設定（`packages/backend/src/spine/currentActor.ts:59`）；欄位由 migration 149 加入（`packages/backend/db/migrations/149_ai_suggestions.sql:12`）。
- 人的建議沿用 AI 的建議、接受、拒絕機制，不另做一套（建議怎麼存、怎麼接受：[AI 協作決定](../agents/decisions-ai-collaboration.md)；
  設計來源：[AI 協作提案](../architecture/proposals/ai-collaboration-2026-10-27.md) §3.2）。
- 臨時工作階段屬於開它的人、不比開的人現在能做的多：[身分只有擁有者與成員](identity-owner-member.md)「臨時工作階段不是第三種身分」。

## 2. 即時與非同步用同一個引擎（Eg-walker）

- 同一段的兩個修改，當時**彼此即時看得到**（同一個即時工作階段裡）就直接合併；**各自離線**改的才顯示成衝突。
  這延續 11-15「同一句兩邊改是看得到的衝突」（[內文的合併要不要改成以修改歷史為主](../architecture/proposals/body-history-merge-2026-11-14.md) §9）。
- 「看得到」由事件圖判斷：每個修改記著它接在哪些修改之後。
- 11-02「`@codemirror/collab`、主持負責排順序」的方向被取代：主持只轉送、保存，不排順序。
- **現況（2026-12-20，不是決定）**：程式裡有一個預設關閉的實驗（[即時共編實驗](../architecture/realtime-collab.md)，PR #2673），做的是上一點寫成「被取代」的
  `@codemirror/collab`、伺服器排順序的方向。那份文件說業主 2026-12-13 把它定為過渡，但沒有連到原話。它算不算這一節允許的過渡、要不要合併，**等業主確認**。
  業主 2027-01-02：那個舊引擎「直接刪」；房間現在只跑 Eg-walker，本點描述的程式已不存在。
- 順序：先把 Eg-walker 用在非同步合併（照 11-15 的影子模式計畫：同上提案 §6、§9），再做陌生電腦的即時工作階段，最後是多一個人。
- 仍然有效：合併只能是 join、內文合併是檢視（[同步的合併只能是 join](sync-merge-is-join.md)）；分頁、裝置、即時協作走同一套機制
  （[跨分頁與跨裝置走同一套同步機制](one-sync-path-tabs-devices.md)）；Eg-walker 的量測與同點插入的先後規則
  （[Eg-walker 量測](../research/eg-walker-bench/report.md)、[先後規則](../research/eg-walker-bench/tiebreak-findings.md)，都是歷史紀錄）。
  換引擎之前，程式的行為仍是[內文三方合併](body-three-way-merge.md)。

## 3. 手機主持即時工作階段（擁有者：「手機主持吧，連雲端硬碟當備選」）

- 取代 11-17 審查時的修正「手機只當橋、VPS 存資料」。手機是完整節點，VPS 之後經一般節點同步拿到結果。
- 手機連不到時，訪客把修改包丟進擁有者的雲端硬碟信箱，由手機之後收、合併。再不行，就用既有的「借用電腦，下載這次的內容」。
- **未解**：訪客不能在借來的電腦上登入擁有者的 Google 帳號。構想是由手機事先產生一次性、有時限的上傳連結，**未查證**。
- 仍然有效：手機是 PGlite 節點（[手機當節點](../architecture/proposals/phone-pglite-node-2026-11-30.md)）；自己的裝置之間怎麼交換
  （[自己的裝置之間怎麼交換](../architecture/proposals/own-node-transport-2026-11-22.md)）；收到的一律檢查、不被信任的電腦只是臨時工作階段
  （[同步的信任界線](sync-trust-line.md)）；連線方式、費用、手機背景限制與部署 B（[即時通道](../architecture/proposals/live-channel-2026-11-17.md) §2–§4）；
  雲端硬碟當信箱、只暫存加密過的修改包（[節點同步的通道](../architecture/proposals/node-sync-channels-2026-11-14.md) §2）。

## 4. 權限只用空間（擁有者選 A）

- 一份授權 ＝ 誰＋能讀的空間＋**一個**編輯等級（看／建議／編輯）＋存活時間（可不設：到期日，或閒置多久失效）。
- 需要不同等級就給兩份授權。
- 過期後才到的修改，照 11-19「晚到的撤權」處理（已套用的改成建議：[共用空間的主場](shared-space-home.md)）。
- 擁有者不在授權裡，什麼都能做。
- 不做資料夾或單則的分享。
- 仍然有效：範圍的單位是空間（[角色、空間、工作階段](../architecture/proposals/roles-spaces-sessions-2026-11-15.md) §3、§10 第 4 題；
  [同步哪些空間](../architecture/proposals/scoped-sync-2026-11-16.md) §9）；撤權與讀取範圍的核對（[decisions-core-sync.md](../agents/decisions-core-sync.md) 第十四、十五批；
  [membership 與權限版本](../architecture/membership-and-permission-epoch.md)）。

## 5. 畫面（擁有者：「都要」）

- 作者顏色預設關。
- 即時工作階段一定有帶名字的游標；誰在線上用筆記上方的小頭像。
- 衝突留在同一則筆記裡選，不產生副本。
- 建議沿用 AI 的建議畫面。
- 擁有者的臨時工作階段顯示成自己的游標「你（臨時）」。
- **AI 寫的字即使作者顏色關著也有淡淡的記號。**
- 一個人用時畫面跟今天一樣。

## 順序

1. Eg-walker 用在非同步合併（影子模式）。
2. 陌生電腦的即時工作階段（手機主持；雲端硬碟信箱備選）。
3. 多一個人。

## 未解

- 第 3 節：訪客在借來的電腦上怎麼把修改包放進擁有者的雲端硬碟（一次性、有時限的上傳連結），**未查證**。

## 實作時必須一起加的程式守門

這些守門在實作那一批的同一個 PR 加（[AGENTS.md](../../AGENTS.md)「收斂一處重複時，同一個 PR 加守門測試」）。現在都還沒有。

1. **只能建議適用所有成員**：`mutate` 的 write_mode 檢查不再只看 `actor.type === 'agent'`（今天：`packages/backend/src/spine/toolScope.ts:57`）；
   守門測試對人、AI、工作階段各給一個 suggest 的操作者，直接寫入都要被拒絕。
2. **建議只有一套機制**：人的建議與 AI 的建議走同一張表、同一個接受／拒絕入口；守門擋第二個建議表或第二個接受入口。
3. **授權只以空間為單位，且每份只有一個等級**：授權的資料形狀沒有資料夾、單則筆記的範圍，等級欄位是單一值（看／建議／編輯其中一個）；守門擋其他範圍與多值等級。
4. **過期與撤權走同一條路**：授權到期、閒置失效與手動撤權都經同一個入口生效（晚到的修改照同一條規則改成建議）；守門擋另開的到期處理。
5. **AI 字的記號不能被作者顏色開關隱藏**：作者顏色關著時，AI 寫的字仍帶記號；守門測試在開關關著時檢查記號還在。

## 附錄：舊文件盤點（2026-12-08）

分類：**仍然現行**＝和五題沒有衝突；**部分過時**＝某一段和五題不同，那一段開頭已加「（2026-12-08 起以 coediting-phase-2.md 為準：…）」；
**被取代**＝整份的方向被換掉。這次盤點沒有找到整份被取代的文件：被取代的都是段落（11-02 的 `@codemirror/collab` 主持排序、11-17 的「手機只當橋」），
所以都歸在部分過時。標了部分過時的文件在檔頭加了「> 主題：共編（以 … 為準）」。歷史紀錄描述過去，不加標註。

| 文件 | 分類 | 哪一段、和哪一題 |
| --- | --- | --- |
| [identity-owner-member.md](identity-owner-member.md) | 仍然現行 | 第 1、4 題沿用的統一角色 |
| [shared-space-home.md](shared-space-home.md) | 仍然現行 | 第 4 題引用的晚到撤權（「決定」第 3 段） |
| [sync-merge-is-join.md](sync-merge-is-join.md) | 仍然現行 | 已寫「之後換成 Eg-walker」 |
| [sync-trust-line.md](sync-trust-line.md) | 部分過時 | 「決定」第 2、3 層：沒有涵蓋訪客把修改包放進雲端硬碟信箱（第 3 題） |
| [no-p2p-intermittent-server.md](no-p2p-intermittent-server.md) | 部分過時 | 「決定」：手機是完整節點、主持即時工作階段（第 3 題） |
| [body-three-way-merge.md](body-three-way-merge.md) | 部分過時 | 「決定」：引擎換成 Eg-walker，看得到的直接合併（第 2 題）；仍是換引擎前的程式行為 |
| [one-sync-path-tabs-devices.md](one-sync-path-tabs-devices.md) | 部分過時 | 「決定」第 1 條的衝突規則連到內文三方合併（第 2 題） |
| [decisions-ai-collaboration.md](../agents/decisions-ai-collaboration.md) | 部分過時 | 「已定的規則」的既有角色維持 `apply`、「AI 角色設定補完」的「直接改」：第 1 題 AI 只能建議 |
| [decisions-core-sync.md](../agents/decisions-core-sync.md) | 仍然現行 | 同步、membership、撤權的段落和五題沒有衝突 |
| [agent-delegation.md](../architecture/agent-delegation.md) | 部分過時 | 「既有角色維持 `apply`，寫入立即生效」：第 1 題 |
| [spaces.md](../architecture/spaces.md) | 部分過時 | 檔頭的「檢視」或「編輯」、「寫入規則」表：第 4 題多了建議等級與存活時間 |
| [sync-protocol.md](../architecture/sync-protocol.md) | 部分過時 | §8 的 Yjs 延後、Postgres 當中心：第 2、3 題 |
| [stampedMerge/README.md](../../packages/backend/src/spine/stampedMerge/README.md) | 部分過時 | 「看見的限制」的晚到撤權待決定：第 4 題照 11-19 |
| [roles-spaces-sessions-2026-11-15.md](../architecture/proposals/roles-spaces-sessions-2026-11-15.md)（提案） | 部分過時 | §4 手機轉手給 VPS、§4.1 與 §6 的 `@codemirror/collab` 主持排序、§3 與 §6 的來賓角色、§10 第 6 題：第 2、3、4 題 |
| [live-channel-2026-11-17.md](../architecture/proposals/live-channel-2026-11-17.md)（提案） | 部分過時 | 「兩種部署」的部署 A、§4 第 3 點、§7「之後的雙人共編」：第 2、3 題 |
| [node-sync-channels-2026-11-14.md](../architecture/proposals/node-sync-channels-2026-11-14.md)（提案） | 部分過時 | §8 第 3 點雲端硬碟「放最後或不做」、第 4 點只承諾「能不能看」：第 3、4 題 |
| [body-history-merge-2026-11-14.md](../architecture/proposals/body-history-merge-2026-11-14.md)（提案） | 部分過時 | §9 第 2 點「同一句就判衝突」：第 2 題只對各自離線的修改 |
| [ai-collaboration-2026-10-27.md](../architecture/proposals/ai-collaboration-2026-10-27.md)（提案） | 部分過時 | §3.2 資料表草稿只寫 AI 的欄位：第 1 題人的建議沿用 |
| [distributed-ready-2026-11-12.md](../architecture/proposals/distributed-ready-2026-11-12.md)（提案） | 部分過時 | 第 4 節「兩邊改到同一句就問人」、晚到的撤權「等業主決定」：第 2、4 題 |
| [block-anchors-2026-11-01.md](../architecture/proposals/block-anchors-2026-11-01.md)（提案） | 部分過時 | §3.4「換成逐字合併需要業主另行同意」：第 2 題已選 Eg-walker |
| [intermittent-server.md](../design/intermittent-server.md)（提案） | 部分過時 | 「離線的多人即時協作」列為不做：第 3 題 |
| [sessions-core-2026-11-17.md](../architecture/proposals/sessions-core-2026-11-17.md)、[sessions-reads-own-2026-11-17.md](../architecture/proposals/sessions-reads-own-2026-11-17.md)（提案） | 仍然現行 | 工作階段走同一條空間判斷 |
| [own-node-transport-2026-11-22.md](../architecture/proposals/own-node-transport-2026-11-22.md)、[add-device-snapshot-2026-11-15.md](../architecture/proposals/add-device-snapshot-2026-11-15.md)、[history-replication-2026-11-22.md](../architecture/proposals/history-replication-2026-11-22.md)、[scoped-sync-2026-11-16.md](../architecture/proposals/scoped-sync-2026-11-16.md)（提案） | 仍然現行 | 交換、快照、歷史、範圍；衝突留在同一則筆記（兩個頭） |
| [phone-pglite-node-2026-11-30.md](../architecture/proposals/phone-pglite-node-2026-11-30.md)、[encrypted-personal-space-reserve-2026-12-03.md](../architecture/proposals/encrypted-personal-space-reserve-2026-12-03.md)（提案） | 仍然現行 | 手機是節點（第 3 題的前提） |
| [body-merge-same-line-2026-11-13.md](../architecture/proposals/body-merge-same-line-2026-11-13.md)（提案） | 仍然現行 | 換引擎前的 `mergeBody` |
| [roles-owner-member-2026-10-22.md](../architecture/proposals/roles-owner-member-2026-10-22.md)（歷史紀錄） | 歷史紀錄，不改 | §4.6「建議目前只有兩級」與第 4 題不同；描述的是當時 |
| [distributed-sync.md](../architecture/distributed-sync.md)（已被取代） | 早已被取代 | 狀態行這次補上連到現行文件（文件守門 (a)） |
| [send-to-phone-2026-11-12.md](../architecture/proposals/send-to-phone-2026-11-12.md)（提案） | 仍然現行【推論】 | 碰面點和第 3 題的雲端硬碟信箱是什麼關係，五題沒有說；沒有直接衝突的句子 |
| [sync-design-vs-literature-2026-11-16.md](../research/sync-design-vs-literature-2026-11-16.md)、[eg-walker-bench](../research/eg-walker-bench/report.md)（歷史紀錄） | 歷史紀錄，不改 | 前者的「不換成文字 CRDT」「信箱延後」是當時的回覆 |
