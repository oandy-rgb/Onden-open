# 交給 AI 代理：終端機、寫程式、看檔案

> 狀態：現行
> 主題：共編（以 [coediting-phase-2.md](../decisions/coediting-phase-2.md) 為準）
> 涵蓋：packages/backend/src/services/agentTools/**, packages/backend/src/services/agentRuntime/**, packages/backend/src/spine/toolScope.ts

方向文件，不是排程中的工作：做法 1（外接代理）與 API 跑法已是現況，做法 2（長時間代理任務）尚未做，實作前再和使用者確認。
和 [harness](harness.md)（技能與 MCP prompts；模型呼叫只在 API 跑法）、[模組庫](module-library.md)（不跑第三方程式）、[AI 協作決定](../agents/decisions-ai-collaboration.md)（待審建議、跑法）一起讀。

## 一句話

Onden 不做終端機、程式開發環境、檔案總管，也不在伺服器上跑任何第三方程式；這些事交給 **AI 代理在 Onden 外面做**。Onden 只負責兩件事：**交代**（用筆記寫指示、用權限決定能碰什麼）和**收結果**（結果經過權限檢查與使用者確認才寫回）。

Onden 的 AI 只有兩條路，共用同一組工具、權限、寫入與紀錄（根目錄 `AGENTS.md`）：**MCP**（使用者自己的 AI 用戶端用限權 token 連進來；終端機與檔案都在用戶端那一邊）、**API 跑法**（伺服器用使用者自己的 API 金鑰呼叫模型，只能提建議，見 [AI 協作決定](../agents/decisions-ai-collaboration.md)）。API 跑法只用 registry 的工具，沒有終端機、程式碼執行或檔案存取；需要這些時走 MCP，在使用者自己的環境做。

## 為什麼

### Onden 不跑第三方程式

這是 [模組庫](module-library.md) 的決定：缺什麼就加官方模組，不讓使用者把程式塞進系統。原因：

- **安全**：Onden 跑在伺服器上、可能多人使用。前端插件跑在頁面裡就能讀到登入狀態和已載入的筆記；後端插件等於直接碰資料庫。Obsidian 的插件沒有沙盒，在單人本機尚可接受，在 Onden 不行。
- **穩定**：開放插件就要承諾介面不輕易變動；每次內部整理（例如 A1–A3）都可能弄壞別人的插件。
- **一致**：每個人的 Onden 都一樣，好用、好教；不會出現「插件互相打架」。

要安全地開放第三方程式，得做前端隔離（iframe／Web Worker 加受控介面）、後端沙盒（獨立程序或 WebAssembly 加能力介面）、插件權限、穩定的版本化介面、審核機制。這是一整個平台工程，現階段不做。


### AI 代理就是「跑在外面的插件」

- 它有自己的執行環境：能開終端機、寫程式、讀檔案、上網。
- 它透過 MCP 讀寫 Onden，權限被 token 限住：token 是唯讀（`read`）或可寫（`write`），能碰哪些空間跟著它的 agent 的空間成員資格（再受空間的「外部 AI」開關限制，見 [空間](spaces.md)）。
- 它出事最多影響它自己的環境，以及 token 允許碰的筆記；碰不到 Onden 的資料庫或伺服器。
- 擁有者在設定 › AI 暫停一個角色後，它的每一把連線碼都回 401，恢復後照舊。「是否被人暫停」只由 `spine/aiPause.ts` 回答：`agent_runners.enabled` 關著**而且**最後一筆開關紀錄是關。只取了 @ 名稱、從沒開啟過的 AI 不算暫停，連線碼照用；沒有 @ 名稱的 AI 沒有「暫停」，只能撤銷 token。
- 撤銷或刪除一把連線碼（含登入方式的連線、以及發碼的人被移除），由它接下、還沒結束的工作在同一個交易裡一起結束（`services/agentTokens.ts`）。接下工作的連線碼改成唯讀或到期後，那份工作的金鑰也跟著只能讀或失效（`spine/currentActor.ts` 每次都看那把連線碼現在的權限與期限）。

所以「把能力外包給代理」等於拿到 Emacs 式的「什麼都能做」，但所有執行都發生在安全邊界外。

## 兩種做法（由近到遠）

### 1. 外接代理（現在就能用）

例如 命令列或桌面的 MCP 用戶端：本身有終端機和檔案存取，透過 Onden 的 MCP 接進來。

> （2026-12-08 起以 [coediting-phase-2.md](../decisions/coediting-phase-2.md) 為準：第 1 題：AI 只能建議。2026-12-29 起可以逐空間改成直接寫，下面描述今天的程式。）

- 使用者在 Onden 寫技能筆記：「讀這個專案的程式碼，產生架構說明，存成筆記」。
- 代理從 MCP 的 prompts 拿到技能（[harness](harness.md)），在使用者自己的電腦上讀程式碼、跑指令，結果用 MCP 的 createNode／updateNode 寫回。
- Onden 這邊看到的是「某個 token 新增了一則筆記」。**結果怎麼生效看被寫的筆記在哪個空間、那個空間給它什麼**（`space_members.ai_write_mode`：建議或直接寫，見 [AI 協作決定](../agents/decisions-ai-collaboration.md)「權限跟著空間」；2026-12-29 業主「同意直接寫」）：
  新加入的空間預設 `suggest`，`updateNode` 變成待審建議、`createNode`／`applyTag`／`removeTag` 被拒絕（改用 `commentOnNote`）；升級前就直接寫的角色升級後也是 `suggest`，要直接寫的空間由擁有者重新選。直接寫的空間裡寫入立即生效，收件匣事後列出供檢視，拒絕時會撤銷這次寫入。
  只有「暫緩的副作用」（outbox 的 `pending_approval`，目前只有 `proposeTagPack` 的 `tag_pack`）是先核准才執行。
  提出的 AI 被移除（`DELETE /api/actors/:id`）時，它還沒核准的提案在同一個交易裡撤回（`services/outbox.ts` `withdrawHeldEffectsOf`，業主 2026-11-23 決定）：
  不再列在待核准清單，核准或拒絕都回 409 `proposal_withdrawn`，歷史裡記成 `EFFECT_REJECTED`、`reason: "requester_removed"`、由 `ACTOR_DELETED` 引起。
  提案本身在事件鎖內、重讀 AI 之後才排進去，所以不會在移除之後才出現。只從某個空間拿掉座位不算移除：AI 還在工作區、還能提案，提案不撤回。代理沒有「發布網站」的工具：發布只有擁有者自己按「發布到網站」（`POST /api/publish`）；將來要讓 AI 發布會重新設計（2026-10-31 業主決定，不留相容層）。
- 自動領工作：[ai-client-on-a-machine.md](../self-host/ai-client-on-a-machine.md)（放在某台機器上的 MCP 用戶端輪詢排隊中的工作並領取）。

#### 代理可用的工具與讀附件

工具以 `services/agentTools/registry.ts` 的 registry 為準（模組的工具由模組登記）。讀取類：`searchNodes`、`getNode`、`getAttachment`、`getNotePage`（筆記的一頁畫成圖）、`getQuestionFile`（提問附的檔案的一頁，只有回答那一題的工作階段讀得到）、`queryView`、`listChildren`、`listSpaces`、`listSuggestions`（建議每一處的結果）、`loadSkill`、`listMySessions`／`getSessionLog`（自己過去的工作階段）、`getSlides`（簡報模組）、`semanticSearch`／`suggestLinks`（語意模組）；寫入類：`updateNode`、`createNode`、`applyTag`、`removeTag`、`suggestEdit`、`commentOnNote`、`setSlideLayout`、`proposeTagPack`。
`queryView` 一次回一頁：帶 `offset` 翻頁，回應的 `total` 是全部符合的列數、`next` 是下一頁的 offset（最後一頁是 `null`），`count` 只是這一頁的列數（[workspace-query.md](workspace-query.md)）。
`read` 等級的 token 含所有讀取工具，包括 `getAttachment`；已發出的 token 帶的是當時展開的清單，不會自動增加，要讀附件須重發或編輯 token 的工具清單。

`getAttachment({ nodeId, ref })` 讓代理看到筆記裡貼的圖（例如手機截圖的錯誤回報）。`getNode` 回傳的 `attachments` 列出正文引用的檔案（`ref`、種類、MIME、大小）。PDF 筆記另有一句 `pdf_note`：抽出的文字在哪、有幾個字元，或抽不出文字（掃描檔）。舊形狀（`pdf_url`）的文字在內文；頁面就是 PDF 的筆記（`note_pages`）文字在結果的 `pdf_text` 欄（每頁一行），內文是使用者自己寫的。AI 面板與 @提及 交給模型的筆記區塊也帶上同一份 PDF 文字（`services/noteTextForAi.ts`，`getNode` 讀 PDF 也經它；見 [harness.md](harness.md)），截斷時指向 `getNode` 拿全文。內文裡「引用一塊」PDF 頁的嵌入（`![[筆記|ink=頁@x,y,w,h]]`）框住的字在 `region_quotes`（`services/regionQuotes.ts`，只取代理讀得到的筆記）。代理沒有取得 PDF 檔本身的方式。規則：

- 代理須能讀該筆記（和 `getNode` 同一套空間／token 範圍；讀不到回 `null`，與不存在無法區分）。
- 檔案須被**這則筆記的正文**引用（`/api/media/<id>`、`![[<id>]]` 或裸 id），且媒體擁有者規則（`canReadMedia`）也允許；不能憑媒體 id 任意取檔，也不能把別處私有圖的網址貼進可讀筆記來取得。
- 圖片經 MCP 回 `image` 內容區塊（加一段文字說明），REST 回 `data_base64`；非圖片只回中繼資料。超過 5 MB 的圖片縮到長邊 1600px 的 WebP，仍過大或無法解碼回 `error: "too_large"`。
- 不增加 token 在 `/api/mcp/*` 以外的權限；呼叫與其他工具一樣寫入 `AGENT_TOOL_CALLED`／`AGENT_TOOL_FAILED`。

`getNotePage({ nodeId, page })` 讓代理看 PDF 筆記（或有頁面清單的筆記）的某一頁：伺服器把那一頁畫成圖，手寫、文字框、圖片都疊上去（`services/agentTools/notePagePicture.ts`；PDF 由 `services/pdfRaster.ts` 的 PDFium 畫，含標註與表單欄位）。`page` 從 1 起算，是筆記自己的頁面順序；回傳一行說明（第幾頁、共幾頁、來自 PDF 第幾頁或是空白頁、上面有什麼）、那一頁 PDF 文字層的文字（有才附）和一張圖；圖上的字和文字不同時以文字為準。權限：筆記同 `getNode`（`readableNote`），PDF 檔與頁上的圖片同 `getAttachment`（`canReadMedia`），讀不到回 `null`。失敗回 `error`：`no_pages`、`page_out_of_range`（附 `page_count`）、`pdf_missing`、`pdf_unreadable`、`render_timeout`（15 秒）、`render_unavailable`（瀏覽器裡的本機版）、`too_large`。`getNode` 的 `pdf_note` 與 harness 的筆記區塊都會提示可以用它。API 跑法（AI 面板）把工具回傳的圖交給模型的方式見 [decisions-ai-collaboration.md](../agents/decisions-ai-collaboration.md) 的「AI 看 PDF 的頁面」。

每個工具的結果在回給 MCP、API 跑法或 `/api/mcp` 之前，都經 `services/harness/aiWithheld.ts` 的 `withoutAiWithheld`
拿掉預設不給 AI 的屬性（目前只有筆記的地點 `_place`）；規則只在那一處，工具不各寫一份（[harness.md](harness.md)）。

每個工具呼叫的稽核紀錄（`AGENT_TOOL_CALLED`／`AGENT_TOOL_FAILED`，含被拒的嘗試）由 `services/agentTools/registry.ts` 經
`spine/currentActor.ts` 的 `appendEventAsCurrentActor` 寫入：先取事件鎖，再重讀代理與 token，再寫。請求通過驗證之後代理被移除、
或 token 被撤，這次呼叫回 401（和從沒發出過的 token 相同），不留稽核紀錄（資料庫不收指向不存在的操作者的事件），
但伺服器記一行 `[auth]` 警告：token id、路徑（`/api/mcp/tools/<工具名>`）、401；不含 token 本身、代理的 id、參數與查詢字串
（`httpError.ts` 的 `logActorGone`，測試：`actorGoneLog.test.ts`）。擁有者要看「被移除的代理最後一次還在打什麼」就看這一行（PR #1875）。

**寫入已提交、回應卻是 401：會發生，只在這一種時機。** 工具自己的寫入（例如 `updateNode` 經 `mutate`）在它自己的交易裡提交；
`callTool` 接著才在**另一個**交易裡寫 `AGENT_TOOL_CALLED`。代理若在這兩個交易之間被移除（或 token 被撤、過期），結果是：

- 那次寫入成立：提交當下代理是成員、有權限，事件記在代理名下，和移除前的其他寫入一樣（要撤回就照一般復原）。
- 沒有 `AGENT_TOOL_CALLED` 也沒有 `AGENT_TOOL_FAILED`：稽核的重讀找不到代理，失敗紀錄同理寫不進去。
- 回應是 401 `{ "error": "unauthorized" }`；上面那一行 `[auth]` 警告會寫。呼叫端不能把這個 401 當成「什麼都沒發生」。
- 一次工具呼叫裡有好幾次各自提交的寫入時，移除前已提交的那幾次成立，之後的那次在鎖後被拒（401）；每一次寫入本身不會只寫一半。
  AI 工作階段裡的呼叫例外：工具的寫入全在 `runCascade` 的同一個交易裡，要嘛全部成立、要嘛全部不成立，但稽核紀錄仍在它之後另寫。

**成功紀錄寫不進去（身分還在）：照樣回結果。** `AGENT_TOOL_CALLED` 在工具的寫入提交之後另寫（`registry.ts` 的 `runRecorded`，
工具與 prompt 共用）。這一筆因為其他原因寫不進去時，回應仍是工具的結果，不寫 `AGENT_TOOL_FAILED`，伺服器記一行
`[agent-tools]` 錯誤（工具名、token id；不含參數）。否則 AI 會以為筆記沒建成而重做一份。只有身分已經不見（上面那種）仍回 401。
工具本身失敗照舊：寫 `AGENT_TOOL_FAILED` 再把錯誤丟給呼叫者。測試：`agentToolRecordAfterCommit.integration.test.ts`。

其他時機都不會：驗證之前就移除的，在驗證就回 401，工具沒跑；工具的寫入在等鎖時移除的，`mutate` 鎖後重讀就拒絕，什麼都沒寫。
測試：`toolWriteThenActorGone.integration.test.ts`（在兩個交易之間移除代理：筆記改了、沒有稽核紀錄、401、一行警告）、
`removedActorCredentialConcurrent.integration.test.ts`（在等鎖時移除：什麼都沒寫、401）。

**每個入口同一個答案。** 「請求登入時的身分在執行中不見了」由一個判斷決定：`spine/currentActor.ts` 的 `actorGoneDuring`。
`httpError.ts` 的 `apiOnError`（所有 REST 路由、`/api/mcp/tools/*`）在把一個非預期的失敗答成 500 之前問它；MCP 協定端點
（`routes/mcpProtocol.ts`）的工具與 prompt 回呼失敗時也問它，有一個是「身分不見了」就把整個請求答成 401，而不是 SDK 包成 200 的工具錯誤
（協定端點的回應因此讀完才送出；無狀態的串流在所有回應寫完就關閉）。判斷看的是身分**現在**還解不解得開（重讀），不是錯誤長什麼樣：
同一個資料庫錯誤，身分還在的請求照樣是 500。所以不管是哪一步撞上不存在的操作者（資料庫對事件的操作者檢查、外鍵、重讀），
都不必在個別路由或工具裡另包 try。測試：`actorRemovedMidRequest.integration.test.ts`（擁有者真的走 `DELETE /api/actors/:id`、
在請求等鎖時提交：REST 讀與寫、協定端點的 `tools/call`、一個人自己的寫入都是 401；邊界判斷本身在兩種資料庫上都測）。

背景工作以「排進佇列時」的操作者名義寫事件（核准的標籤包 `TAG_IMPORTED`、派生工作的 `DISPATCHER_FAILED`）不拒絕：
那個操作者已被移除時，工作照樣完成，紀錄改簽系統（`REMOVED_ACTOR_REF`，被移除者的 id 放在 payload 的 `removed_actor_id`），
見 `spine/currentActor.ts` 的 `signatureForCapturedActor`，測試：`capturedActorRemoved.integration.test.ts`。

### 2. 長時間的代理任務（更遠，尚未做）

「每週整理一次收件匣」「把整個資料夾的 PDF 讀完做成筆記」這種要跑很久、可能要排程的工作，交給代管的代理服務（例如 服務商提供的代管代理：自己的容器、可排程、可長時間執行）。


- Onden 發出任務（指示＋權限受限的 token），代理在外面跑，結果透過 MCP 寫回。
- 接到 Onden 的**副作用系統**（outbox）：寫入完成後可靠地觸發後續動作、失敗會重試、有紀錄；現有的 `pages_push`、`rss_fetch` 都是這樣註冊的。新增一種副作用 `agent_task`，觸發方式可以是：
  - 筆記貼上某個標籤（例如 `{代理任務}`）；
  - 使用者按「交給代理」；
  - 排程。
- 任務狀態（排隊、執行中、完成、失敗）和花費寫回那則筆記，看得到、可以取消。


## 要守住的規則

- 面板提問的附圖只傳給當次工作。圖片不放進筆記內文、歷史文字或工具紀錄；工作結束時清掉暫存欄位。回答程式須在領取時宣告支援圖片，以免只收到文字就回答。

1. **終端機和程式碼絕不在 Onden 伺服器上執行**，只在代理自己的環境。
2. **代理的權限只透過 token 給**：唯讀或可寫，空間範圍跟著 agent 的空間成員資格；預設最小。不給一般 REST 存取（現有邊界：bearer token 只能用 `/api/mcp/*`）。
3. **寫回要能檢視、能復原**：代理的寫入走正常的權限檢查與事件紀錄；每個空間的寫法（`suggest`／`apply`）決定是先給人審、還是立即生效後事後檢視（拒絕即撤銷）。需要「先核准才生效」的動作，要做成暫緩的提案（像 `proposeTagPack` 那樣）。
4. **送出的資料受「外部 AI」開關限制**：開關關著的空間，筆記不會送給代理。
5. **沒有預設模型、Onden 不選模型**：MCP 的代理用哪個模型由使用者在自己的 AI 選，Onden 沒有設定；API 跑法的服務、金鑰與模型由擁有者自己在設定 › AI 填，金鑰只存在伺服器、加密保存，模型沒有預設。
6. **花費看得到、有上限**：API 跑法每個 session 最多 12 回合、每月 token 上限（或擁有者明確選「不限」），用量記在 session；MCP 的花費在使用者自己的訂閱，Onden 看不到。長時間任務（做法 2）若做，要同樣記錄用量並設上限。
7. **技能是指令、筆記是資料**：只有使用者自己寫的技能筆記能當指令；讀進來的其他筆記一律當資料（和 harness 的規則一致）。
8. **AI 寫的、還沒被接受的內容不自己載入外部資源**：AI 面板的回答顯示網址和「載入」按鈕，按了才抓；只有 `data:`／`blob:` 位址和上傳到 Onden 的檔案直接顯示（`packages/frontend/src/components/OutsideContent.tsx`，只套在 `AiAnswer`；編輯器裡的建議、建議列與比較畫面本來就只顯示文字）。使用者自己筆記裡的圖片照常載入；回答放進筆記、建議被接受之後，就和筆記的其他內容一樣自己載入。角色直接寫（`apply`）時，一次寫入若讓筆記多出原本沒有的外部圖片、影音或嵌入（含被畫成封面的屬性），整次不寫進筆記：改內文的存成建議，新筆記回拒絕（`spine/aiWrite.ts`；哪些算外部內容由 `@onden/markdown/outside-content` 回答）。

### 負責範圍

Onden 對自己的規則負責，也對自己附的程式和自己發起的任務負責。外部工具在使用者的電腦上能做什麼，由那個工具的設定決定。

- 上面的權限規則管的是經過 Onden 介面的存取。和桌面版在同一台電腦、同一個帳號下執行的程式，能直接讀桌面版的資料與鑰匙檔（`secrets.json`，只靠檔案權限 0600 擋別的帳號；位置見 `packages/desktop/src/dataLayout.mjs`），不經過這些規則。
- 做法 2 的「交給代理」還沒做。以後要做需要：代理自己的鑰匙、伺服器記下的核准、範圍與期限、限定可讀的筆記、結果先當建議。

## 對照：Onden 的「可程式化」

Onden 沒有 Emacs Lisp，但有三條路讓使用者自訂行為，都不需要把程式放進系統：

| 方式 | 像 Emacs 的什麼 | 例子 |
|---|---|---|
| 用筆記定義行為 | 設定檔、小指令 | 技能筆記、查詢區塊、標籤的欄位與行為規則、範本 |
| 外部程式透過 MCP／API | 外部套件 | 命令列或桌面的 MCP 用戶端、自己寫的腳本（token 限權） |
| 官方模組 | 官方套件 | 複習、引用、網站、RSS、白板 |

這份文件說的「交給代理」，是第二條路的延伸：讓外面的程式不只讀寫筆記，還替使用者做終端機、程式、檔案這類事情，再把結果帶回 Onden。

## 建議的順序

1. **現在**：做法 1 已可行；怎麼開限權 token 見設定 › AI 的連線碼，自動領工作見 [ai-client-on-a-machine.md](../self-host/ai-client-on-a-machine.md)。
2. **更之後**：常有長時間工作時，再做 `agent_task` 副作用與任務狀態（做法 2；目前程式裡沒有 `agent_task`）。

## 參考

- [harness](harness.md)：技能與 MCP prompts（Onden 不呼叫模型）
- [模組庫](module-library.md)：官方模組、不跑第三方程式
- [空間](spaces.md)：token 的空間範圍與「外部 AI」開關

## 歷史

### 2026-10-14　最初的想法

2026-10-14，note-0f 依使用者的想法寫成：「終端機、寫程式、看檔案總管，也許這些能當副作用外包給 AI」。

### 2026-10-23　權限與唯一 AI 路徑（後來被 2026-10-30 部分推翻）

> **2026-10-23 更新（後端）**：規則 2 的「token ＝ 哪些空間 × 哪些工具」已改為「token ＝ 唯讀／可寫」；
> 空間範圍永遠等於 agent 自己的空間成員資格（再受空間的「AI 可讀取」開關限制），沒有 per-token 空間清單與簽發者夾住。

> **2026-10-23：MCP 是 Onden 唯一的 AI 路徑。** 內建的 API AI（伺服器拿 API key 呼叫模型）已整個移除，見 [harness](harness.md)。下面「三種做法」裡的第 2 種（內建 AI 用服務商的伺服器端工具）因此**作廢**，只留作歷史；第 1 種外接代理就是現在的做法，第 3 種長時間任務也會走外接代理（@ai 提及）。

### 2026-10-30　API 跑法加回來

> **2026-10-30 更新**：AI 角色多了「API 跑法」（伺服器用使用者自己的金鑰呼叫模型，只能提建議；工具、權限、寫入、紀錄與 MCP 同一份），
> 見 [決定紀錄](../agents/decisions-ai-collaboration.md)。MCP 跑法不變（原本的「訂閱」併進 MCP，見決定紀錄 2026-11-01）。

### 2026-10-23　原「三種做法」的第 2 種：內建 AI 用服務商的伺服器端工具（已作廢）

原本想在 harness 的 H5 工具迴圈裡接 服務商的伺服器端工具（程式碼執行、網頁抓取）。內建 API AI 已於 2026-10-23 移除，Onden 不再呼叫任何模型；
需要這類能力時，由使用者自己的 AI（做法 1）在它的環境裡做，結果經 MCP 寫回。
