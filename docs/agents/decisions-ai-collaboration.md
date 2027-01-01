# AI 協作的決定：AI 的修改先是「待審建議」

> 狀態：現行
> 主題：共編（以 [coediting-phase-2.md](../decisions/coediting-phase-2.md) 為準）
> 涵蓋：packages/backend/src/services/aiSuggestions.ts, packages/backend/src/test/guards/aiDirectWriteDoors.ts, packages/backend/src/services/aiSuggestionBlocks.ts, packages/backend/src/services/agentRuntime/**, packages/backend/src/services/agentSessionMemory.ts, packages/backend/src/services/aiRoles.ts, packages/backend/src/services/aiSetup.ts, packages/backend/src/services/selectionDelivery.ts, packages/backend/src/services/panelChat.ts, packages/backend/src/spine/toolScope.ts, packages/frontend/src/settings/ai/**, packages/frontend/src/components/infoAi/**

分批的範圍、被取代的做法與當時的進度在 [decisions-ai-collaboration-history.md](decisions-ai-collaboration-history.md)；本文只寫現在成立的規則。

何時讀：改 AI（API 跑法、MCP、@ai）對筆記的寫入、待審建議（接受／拒絕／過時）、`write_mode`、@ai 的回覆、
AI 工作階段的整組復原，或在 `mutate` 附近加「某種操作者只能寫某些事件」的規則時。

> 2026-11-01：AI 整個是可關閉的模組 `ai`（預設關著、同意一次才開、關掉資料照留），見 [ai-is-a-module.md](../decisions/ai-is-a-module.md)。

設計提案：[ai-collaboration-2026-10-27.md](../architecture/proposals/ai-collaboration-2026-10-27.md)（PR #874）。AI 只有兩種跑法（API、MCP），兩者的修改都先是「待審建議」；
伺服器呼叫模型只在 API 跑法，用使用者自己的金鑰，永遠只能提建議（根目錄 `AGENTS.md` 的規則）。

## 已定的規則

> （2026-12-08 起以 [coediting-phase-2.md](../decisions/coediting-phase-2.md) 為準：第 1 題：AI 只能建議；`mutate` 的只能建議之後擴大到所有成員，人的建議沿用這裡的建議、接受、拒絕機制。下面「既有角色維持 `apply`」與「AI 角色設定補完」的「直接改」描述今天的程式。）

- **預設審核規則**：AI 加進任何空間都是 `suggest`，已存在的角色與其 MCP token 升級後也是（見下面〈權限跟著空間〉）。`actors.write_mode` 欄位（預設 `apply`；`createActor` 對 agent 寫 `suggest`）不再決定任何寫入。
- **誰能提建議**：對該筆記有 `write_node` 才能提；新增筆記與標籤變更在 `suggest` 下被 `mutate` 拒絕（`suggest_only`），訊息指引改用留言。
- **@ai 回覆**：`suggest` 角色完成時，回覆存在 session（`reply_markdown`），不寫筆記；使用者按「插入筆記」呼叫 `insertReplyAsSuggestion`，建一則 insert 建議。`apply` 的既有 agent 照舊把回覆寫進筆記。
- **未處理的建議**：不刪除、不自動拒絕；超過 `OLDER_AFTER_DAYS`（30 天）標「較舊」（`suggestionsForNode` 回 `older`）。
- **被移除的 AI，它的待核准提案一併撤回**（業主 2026-11-23）：移除 AI 時，它提出、還沒核准的標籤包（outbox `pending_approval`）在移除的同一個交易裡結束為「已撤回」，
  不再出現在待核准清單、不能再被核准，歷史記 `EFFECT_REJECTED`（`reason: "requester_removed"`，由 `ACTOR_DELETED` 引起）。別的 AI 的提案不受影響。
  以前留下的漏網提案在核准時被拒並撤回。入口：`services/outbox.ts` `withdrawHeldEffectsOf`；測試 `removedAgentProposals.integration.test.ts`。

## 已實作的契約

### 權限跟著空間（2026-12-29，業主：「同意直接寫，三點一起排進去」，[#3863](https://github.com/oandy-rgb/Onden/issues/3863) 第一張）

- 存在 AI 的成員資格上：`space_members.ai_write_mode`（`suggest`｜`apply`；migration 362）。「只能看」是既有的 `permission = 'view'`，蓋過它。新加入的空間一律 `suggest`；
  把成員改成不能編輯會同時把它設回 `suggest`，之後再給編輯不會自動變回直接寫。「只能看／建議／直接寫」是一個選擇，兩欄在節點之間是同一個同步單位，後做的選擇整格勝出。升級後每個既有成員資格都是 `suggest`（先給我看），原本整體是「直接改」的 AI 要到各空間重新選一次「直接寫」（畫面照樣先問一次）：只會變嚴、每台算出的值相同，升級不留寫入（2026-12-30 合併負責人在 [#3883](https://github.com/oandy-rgb/Onden/pull/3883) 的決定，不是業主的話）；`actors.write_mode` 之後不再決定任何寫入（欄位留著）。
- 判斷在 `mutate()` 一處：`spine/aiWrite.ts` 看**被寫的筆記**在哪個空間（寫之前與寫之後各一次，搬動與連結兩端取較嚴的）；看不出空間的寫入一律拒絕（等於只能建議）。工作階段的 `suggest` 仍然蓋過它。
- 哪些事件「直接寫」可以做：`spine/aiDirectEvents.ts` `AI_DIRECT_EVENTS` 逐一列出（守門 `test/guards/aiDirectEvents.guard.test.ts`，新事件沒列就紅，沒列的一律拒絕）。任何模式都不行：永久刪除與沒有反向操作的刪除、發布與公開設定（`_published` 由唯一寫入處 `storeAttributeState` 擋，只放行新筆記依所在位置帶的「不發布」）、成員與權限（含自己的）、連線鑰匙、接受建議、標籤定義。
- 設定：`PATCH /api/ai/roles/:actor_id` 的 `space_write {space_id, ai_write}`（只有擁有者）；改成直接寫前畫面要人確認。`PUT /api/spaces/:id/members/:actorId` 只收 `ai_write: "suggest"`（只能收緊）。
- 同步：`space_members` 的單位 `permission` 是 `permission+ai_write_mode` 的組合（`SYNC_DATA_SHAPE_VERSION` 53，舊版節點整包拒收）；舊備份沒有這欄，回來是 `suggest`。
- 下面「已定的規則」與〈AI 角色設定補完〉裡以 `actors.write_mode` 說明的部分由本節取代。

### 誰只能提建議：`write_mode`，由 `mutate` 強制

- `actors.write_mode`（`suggest`｜`apply`）是 agent 自己的設定，與 token 一起由 `spine/currentActor.ts` 讀成 `TokenScope.writeMode`
  （每次寫入都在事件鎖後重讀；請求內容、舊的 actor 快照都不能改它）。
- `mutate()` 對 `actor.type === 'agent'` 且 `writeMode === 'suggest'` 的操作者，**只允許** `AI_SUGGESTION_CREATED`，其他事件拋 `ScopeError('suggest_only')`
  （`spine/toolScope.ts` `assertWriteModeAllows`）。任何入口只要走 `mutate` 就被擋，不靠工具清單隱藏；級聯（cascade）沿用根操作者，同樣被擋。
- 工具：`updateNode` 在 `suggest` 下改為存建議（回 `status: "suggested"`，模型看得到筆記沒改）；新工具 `suggestEdit`（同參數，任何模式都能用）與
  `commentOnNote`（留言）。`createNode`／`applyTag`／`removeTag` 在 `suggest` 下被 `mutate` 拒絕，錯誤訊息要模型改用留言說明。
  既有 token 的 `allowed_tools` 是發行當時展開的清單，**不會自動多出新工具**（既有規則）；`updateNode` 仍可用並自動轉成建議。

### 建議怎麼存、怎麼接受

- 表 `ai_edit_suggestions`（一次提議：筆記、提議的 agent、session、AI 讀到的內文與標題＝合併基準）與 `ai_edit_suggestion_items`（一處：replace／insert／delete／title／comment；
  以段落為單位，用「段落文字＋第幾個相同段落」定位，不用字元位置）。`services/aiSuggestionBlocks.ts` 做段落切分、差異與套用（圍欄程式碼視為一段）。
- **接受＝一次被約束的 `updateNode`**（`services/aiSuggestions.ts` `acceptSuggestionItems`）：事件鎖內以接受者**目前**的權限，把選中的處套在 AI 讀到的內文上，
  用 `baseMarkdown` 三方合併到現在的內文；`updateNode` 新選項 `onConflict: "refuse"` 讓「雙方改了同一行」整次不寫（`BodyConflictError`），不覆蓋使用者剛寫的字。
  「全部」先整組一次；合不進去就逐處（每處 `withSavepoint`），合不進的標 `stale`（沒寫入，畫面說「這段你已經改過了」），其餘照寫。
  事件操作者是接受的人；`NODE_UPDATED` 的 `tx_meta.suggested_by = { actor_id, session_id }` 連回提議者。
- 一段被 AI 改寫、但 AI 沒寫 `^id` 時，套用會補回它原本的 `^id`（別的筆記用它連到這一段，AI 改字不該弄斷連結）；接受時的 `updateNode` 也補回區塊節點遺失的 id（`writeBlockIds: true`，和 agent 工具自己的存檔一樣）。
- 狀態只由 `UPDATE … WHERE status = 'pending'` 守衛轉移，終態不變：`accepted`／`rejected`／`stale`／`void`（筆記被移到別的空間）／`replaced`（同一 session 對同一筆記再提一組，舊的 pending 在同一交易標 `replaced`）。
  兩個裝置同時接受：一個成功，其餘回 `alreadyDecided`；同一提議重送（重試的工具呼叫）回已存在的那組，不重複建立。
- 事件：`AI_SUGGESTION_CREATED`（agent，目標是筆記）、`AI_SUGGESTION_ACCEPTED`／`AI_SUGGESTION_REJECTED`（人，與狀態同一交易）。
  失敗的嘗試（過時、沒權限）不是事件；沒權限時所有處維持 pending。建議的可見性＝能讀該筆記；只有可編輯者能接受／拒絕（`canDecide`）。
- 路由：`GET /api/ai-suggestions?node_id=`、`POST /api/ai-suggestions/:id/accept|reject`（`item_ids` 或 `"all"`；token 不能決定）、`POST /api/agent-sessions/:id/insert-reply`。

### 復原

`services/history/agentRuns.ts` 的「執行」也收 `tx_meta.suggested_by.session_id` 有值的 `NODE_UPDATED`（以提議者為 agent、session 為 run），
所以 History 的「復原這次修改」包含已被接受的處（照舊三方合併、不覆蓋後續編輯）。`revertSession`（@ai 整組復原）另把該 session 還在 pending 的處全部拒絕，
並對已接受的處走同一個 run 復原；使用者之後自己改的行保留。沒有 session 的建議（常駐 MCP token）不成為 run：已接受的處當一般編輯復原。

## 和提案文件不同之處

- **表名** `ai_edit_suggestions*`，不是 `ai_suggestions*`：後者已被一張無人使用的舊表（summary／tags／edge，bootstrap 仍會讀）占用，本批不動它。
- **migration**：`149_ai_suggestions.sql`（提案原寫 142–145）。
- `AI_SUGGESTION_ACCEPTED` 由 `NODE_UPDATED` 的 `within` 在同一交易以級聯寫入，因果上在 `NODE_UPDATED` 之後（提案寫它是根）；分組靠 `suggested_by`，不靠因果鏈。
- `suggested_by` 放 `tx_meta`，不放 `payload`（payload 是同步與歷史消費者讀的內容欄位）。
- 被刪進垃圾桶的筆記：建議隱藏（讀取一律只看 live 節點），從垃圾桶還原後回來；不標 `void`。移到別的空間才標 `void`。

## 還沒做

- 新增筆記與標籤變更的建議：`suggest` 下一律被 `mutate` 拒絕，只能用留言說明。
- MCP 跑法沒有「列出待領取請求」的工具：請求等使用者的 Claude 經 runner 介面領取。

## 測試在哪

`packages/backend/src/test/aiSuggestions.integration.test.ts`（授權允許／拒絕、撤權、競態、stale、void、冪等重送、交易回滾、整組復原含已接受的處）、
`aiSuggestionBlocks.test.ts`（段落差異與套用）。

## API 跑法

業主 2026-10-30：「加回來，但共用 mcp 的架構」（部分推翻 2026-10-23）。伺服器可以用使用者自己的金鑰呼叫模型，但工具、權限、寫入、紀錄全部與 MCP 同一份，不另寫第二套工具或權限。
寫不寫得進去依各空間的成員設定（〈權限跟著空間〉）；**API 跑法永遠 suggest**。

### 契約

- **跑法層** `services/agentRuntime/`：`AgentRuntime { kind, availability(role), dispatch(session) }`，`RuntimeKind` 只有 `api`、`mcp`（`types.ts`），用 `runtimeFor(kind)` 取得、`chooseRuntime()` 決定新 session 用哪一種。
  `mcp` 是被動的：`dispatch` 什麼都不做，session 排隊等使用者的 AI 用戶端（手動開，或放在某台機器自動領）來取；`api` 的 `dispatch` 在建立 session 的同一交易入列 `agent_session_run`。
- **API 跑法**只在 `services/agentRuntime/api/`。**不用任何模型 SDK**（`harnessBoundary.test.ts` 擋）：`protocols/` 是唯一知道供應商與傳輸格式的地方（`/v1/messages`、`/v1/chat/completions`，見下方〈AI 中立〉），工具迴圈由 `run.ts` 自己跑，每個 session 最多 `MAX_TURNS`（12）回合、每次回覆最多 `MAX_OUTPUT_TOKENS`。
  - 工具：`tools.ts` 把 `listTools()` registry 的讀取與寫入工具描述給服務，模型要呼叫時走**同一個 `callTool`**（同樣的許可檢查、限速、`AGENT_TOOL_*` 稽核）。不給 `proposeTagPack`（它走 outbox 的待核准，不經 `mutate`，spine 的規則管不到）；registry 裡沒有發布類工具。
  - 身分：`actorForRuntimeSession(session)` 是唯一能做出 API session 身分的函式（`test/guards/aiRuntime.guard.test.ts` 鎖定呼叫者）。它是一般 session token（`agent_tokens.session_id`），所以空間範圍、撤權、事件鎖後重讀都沿用。
  - **只能提建議**：`agent_sessions.write_mode` 由資料庫約束——`runtime = 'api'` 的列一定是 `suggest`（遷移 150）；`resolveCurrentActor` 重讀時 session 列是 `suggest` 就蓋過 agent 自己的 `actors.write_mode`（設成 `apply` 的角色，它的 API session 仍是 `suggest`），`mutate()` 對 `suggest` 身分只放行 `AI_SUGGESTION_CREATED`（`assertWriteModeAllows`，含巢狀事件）。請求內容不能改它。
  - 交付（`deliver.ts`）：@ai 提及的最終文字存在 session 的 `reply_markdown`，由人按「插入筆記」才成為一則建議；小動作（`kind='selection_action'`）的結果在串流結束後以一則 `replace` 建議交付（`selectionDelivery.ts`；選取文字已變或出現多次 ⇒ `selection_changed`，不建議）。
  - 讀取：送給模型的內容只經 `renderSessionPrompt`／`harness.prompt()`（讀取政策 ∩ AI 是該空間成員，`filterToAiReachable`）。
  - 金鑰：`ai_credentials`，AES-256-GCM（`ONDEN_SECRET_KEY`，經 `services/serverSecret.ts`；分兩次部署：現在讀第 1 版（AAD＝row id）與第 2 版（AAD＝`ai-credential:<row id>`），仍只寫第 1 版、不改寫已存的列，所以回滾到前一版不會讀不到。**第二步（待做）**：改寫第 2 版並把舊列重封，全部重封後拒絕第 1 版；在那之前，同一把伺服器金鑰下的行事曆網址密文搬到同 id 的列仍解得開），只回傳標籤與後四碼；明文只能由 `loadApiKey()`（經 `loadService`）取得，且只有 `agentRuntime/api/` 能讀（`aiRuntime.guard.test.ts`）。沒有 `ONDEN_SECRET_KEY` 或沒有金鑰 ⇒ `runtimeAvailability` 不列 `api`，前端不出現 API 選項（不是灰掉）。
  - 模型：**沒有預設**；清單用金鑰向服務即時取得；設定角色時驗證該模型對這把金鑰存在且未停用（`aiRoles.ts`）；run 時服務回模型不存在 ⇒ `markModelRetired` 寫 `api_model_retired_at`，API 暫停、角色顯示要重選，不自動換。
  - 上限：第一次啟用 API 要答「每月上限」或「不限」（`api_cap_choice`，沒答不能跑，`cap_unanswered`）；上限以 token 為準（`monthly_cap_tokens`，`monthTokensUsed` 算本月 UTC 的輸入＋輸出）；每回合 `recordUsage` 把用量寫進 session 與紀錄。
    金額只是估計：價格是使用者在金鑰上自己填的每百萬 token 價格，沒填就只有 token（`cost_estimate_micro_usd` 為 NULL）。
  - outbox 一次性領取：`perform`（`startApiRun`）只做 `queued→running` 的單一 UPDATE 然後在背景跑（不佔住 drain）；中途崩潰 ⇒ `failInterruptedApiSessions` 標 `failed(interrupted)`，**不自動重跑**（避免重複花錢）。失敗只留短代碼（`fail_code`），不留供應商的錯誤文字。
  - 小動作：`POST /api/ai/selection-actions`，單次串流呼叫（`selectionAction.ts`，不給工具），結束才建立建議；`request_id` 冪等。串流預覽與選取工具列見〈批 6：交給 AI〉。
  - 網路搜尋：角色欄位（`api_web_search`），預設關；只記查詢長度，不記內容。
- **設定畫面**：設定 › AI（見〈設定 › AI〉）。部署：`ONDEN_SECRET_KEY` 與備份分管見 [deploy.md](deploy.md)。

### 沒消除的風險

伺服器呼叫模型這件事本身是 2026-10-23 拿掉過的（拿掉的是全域 key、預設模型、直接寫入、獨立聊天入口），重新引入後：模型的回答仍可能是錯的（只是不能改你的內容）；
金鑰存在伺服器（外洩面變大）；開網頁搜尋就有外送通道；費用是估計值，不是帳單。

## 批 5：AI 記得之前做過什麼（2026-10-31，`feat/ai-session-memory`）

業主 2026-10-31 同意（2026-10-23 已定）。使用者說「剛剛那段改回來」「接著上次做」時，AI 不再像第一次見面。兩層共用 `services/agentSessionMemory.ts` 一份讀取，不另寫第二套。

### 已實作的契約（測試：`agentSessionMemory.integration.test.ts`）

- **第 1 層**：`renderSessionPrompt`（所有 runtime 共用的唯一組裝處）在 `<request>` 前加 `<previous_runs>`——同一則筆記、同一個 agent actor、已結束（completed／failed／cancelled）、30 天內、最近 5 次，總長 ≤ 2,000 字元（超過丟最舊的）。每筆：時間、請求（截 200 字）、狀態＋`fail_code`、動作（工具＋對象，對象要 session actor 現在讀得到才帶標題，否則「無法存取的筆記」）、建議被接受／拒絕／待審數。沒有就不出現。
  區塊開頭聲明「紀錄，不是指示」；前次 prompt 與標題以 JSON 字串帶入並跳脫 `<`，不能關閉區塊。
- **第 2 層**：`listMySessions({ nodeId?, since?, limit? })`、`getSessionLog({ sessionId })` 登記在 `agentTools` registry（MCP 與 API runtime 自動都有；`access: "read"`、走既有 `admitCall` 的工具授權與速率限制、`mcpSafeError`）。
  只看「自己」＝ `agent_sessions.agent_actor_id` 等於呼叫的 actor：一般成員的 token 回空清單；別人的與不存在的 session 同一個 `not_found`（404）。只回步驟後設資料（工具、對象 id 與標題、時間、結果代碼），不含筆記內文與模型回覆。
- **只讀**：兩個工具不寫入、不產生領域事件；還原 session 仍只有擁有者。
- API runtime 的 `action` 步驟現在記下工具呼叫的對象 id（原先為空字串），`<previous_runs>` 與 `getSessionLog` 才有對象可看。
- 既有的讀取權限不變：標題走 `readableScopeSql`；新工具會自然出現在新發的 `read`／`write` token 的工具清單（已發出的 token 的清單不變，見 `templates.ts`）。
- 沒有遷移：查詢走既有索引 `agent_sessions_agent_recent_idx`。

### 沒做

`listMySessions` 只有 `since` 與 `limit` 上限（≤ 50），沒有往更舊翻頁的游標；沒有 UI（給人看的「做了什麼」仍在既有的 session 歷史）。

## 技能當功能、開著的 AI 自己挑（2026-10-31，`feat/skills-as-function`）

業主看過示意後「先這樣試試」。契約與位置見 [harness.md](../architecture/harness.md)〈AI 自己挑技能〉、
[skills-and-presentation.md](../architecture/skills-and-presentation.md)〈2026-10-31 技能是功能〉。

- **技能是功能不是標籤**（判斷法：功能關掉後這個分類還有沒有意義）：`#技能` 不在任何標籤清單、選擇器、搜尋、指令面板、`{` 選單出現；
  「當成技能」開關就是加／移除模組的內部標籤，資料不變、不寫遷移。規則集中在 `isTagShown`（`lib/nodeTags.ts`），模組用 `noteSwitch` 宣告。
- **AI 自己挑取代「一律手動」**：開著「給 AI 用」的技能（`ai` 鍵沒寫＝開）才列進 `<available_skills>`；關著的只有點名才用。
  `loadSkill` 是 registry 裡唯一的載入工具，與點名技能走同一套讀取權限與「AI 是該空間成員」的規則；工具回 `null` 不洩漏技能存不存在。
- **不變**：AI 的結果仍是待審建議；不新增模型呼叫、預設模型、全域金鑰；API 跑法以外不 import 模型 SDK。
- **取捨**：`GET /api/skills` 列出全部並附 `aiUse`（設定頁要顯示關著的，`?for_ai=1` 才只列開著的）；MCP `prompts/list` 只列開著的，
  `prompts/get` 以名稱點名關著的照常可用（該次請求才註冊）。內建技能預設全開，可在設定頁逐一關掉（帳戶設定 `aiSkillsOff`）。
- **沒做**：AI 不能自己新增或修改技能；`<available_skills>` 不排序到每則筆記的歷史使用率；「稍後讀」「複習」尚未改成筆記開關（擴充點已留）。


## 批 6：交給 AI——選取文字與段落（2026-10-31，`feat/hand-to-ai`）

設計見提案 §5.1。**不改既有決定**：結果一律是待審建議；API 跑法永遠只能提建議；沒有預設模型；不新增 prompt 資料表。

### 已實作的契約

- **技能**：內建 `rewrite`／`shorten`／`translate`／`explain`（`harness/builtinSkills.ts`，與 `expand`／`fix` 同為文字技能，預設全開，可在設定逐一關掉）。
  「解釋」沒有在任務清單裡，但預設動作要有，所以補了：回傳原文＋一則引用區塊的說明，結果仍是替換選取文字的建議。
  選單列出的動作＝「內建技能存在且對 AI 開著」（`offeredActions`）；關掉的不出現。
- **入口**：選取工具列新增圖示按鈕 `ai`（和其他格式一樣可在設定›工具列調整；用圖示不用字，這樣手機列只標兩個 Onden 按鈕的限制不會把它擠進「更多」）；
  「這段」選單新增一項「AI」（桌面段落把手與手機底部列的「這段」是同一份選單，所以手機也有，沒另做長按）。
  段落對象＝該段文字去掉結尾的 `{標籤}` 與 `^id`（模型改寫時不會弄丟）。只在能編輯的筆記出現（唯讀不畫）；離線時選單只顯示原因。
- **用哪個角色、哪種跑法**：`GET /api/ai/hand-to-ai?node_id=` 回傳 `can_hand_off`（沒有該筆記的 `write_node` 就是 false）與每個角色現在可用的跑法
  （誰能送沿用 @ 提及的 `mentionablesFor` 規則；只列目前能用的）。`POST /api/ai/selection-actions` 多一個 `runtime`，只管這一次；沒給＝角色的預設跑法。
  - API：單次串流，結束才建立建議（原有）。
  - 訂閱／MCP：`kind='selection_action'` 的 session 排隊等領取，由 runner／使用者的 Claude 用同一個 `finish()` 回覆；`finish` 對選取動作改為建立同一種「替換選取文字」建議
    （`services/selectionDelivery.ts`，API 與這條路共用）。MCP 沒有可用 token 時拒絕（`runtime_unavailable`）。
- **串流預覽**：`GET /api/ai/selection-actions/:id/stream`（SSE，只有發起人或擁有者）送 `{kind:"text"}` 片段與 `{kind:"step"}` 步驟，最後一個 `{kind:"end", status, fail_code}`。
  預覽只存在這個 process 的記憶體（`agentRuntime/api/liveRun.ts`），不寫資料庫；API 跑法與 MCP runner（經 `POST /api/mcp/sessions/:id/events` 回報的 `action`／`message`）共用這條預覽通道，面板對話（`useNoteChat.ts`）兩者皆可即時串流。建議的內容仍來自結束後的完整文字，所以預覽與建議一致。
  - **runner 的文字**：回答程式的 Claude Code 轉接器用 `--include-partial-messages`，邊寫邊送。只有最後一段訊息是答案，所以新訊息的第一段帶 `replaces: true`（工具前的那句話、被重送的訊息），伺服器送 `restart` 再送新字。Codex 的 `exec --json` 只在寫完後給整段文字，不串。
  - **拒絕就收回**：回答被拒（用了別的工具、讀不懂的行、伺服器不收）→ session `failed` → 通道結束，面板只剩失敗說明，先前顯示的字不留在回答裡（進度紀錄表仍有，畫面不顯示它）。
  - **晚領也收得到**：面板跟上串流時 runner 可能還沒領（電腦在忙別題）；路由先開好通道等它，session 結束（`closeSession`，提交後）關掉。
- **開著的筆記已在提示裡**：@ 提及與面板提問的 `rendered` 本來就帶那則筆記全文（上限 `FOCUS_NOTE_BLOCK_UNITS`，和讀取工具同一套讀取政策與 AI 的成員資格）。標題行帶它的 id（改它、留言不用先搜尋），系統提示寫明不必為了讀它再呼叫 `getNode`。「交給 AI」只帶選取的文字（不變）。
- **取消**：`cancel()` 結束 session 後呼叫 `abortLive`，中止模型呼叫（不再計費）；交付前再檢查 session 還在執行，已取消就不建立建議。
  取消與完成同時發生時以先到者為準（取消回 `session_ended`＝建議已經產生，這是完成的結果，不是半則建議）。
- **畫面**：結果浮動卡用 `ui/Popover`；訂閱／MCP 沿用 @ai 狀態卡的文字（`sessionCard`），輪詢同一個 session；失敗只顯示一句白話，不顯示代碼。
  完成後重新讀取建議列表，差異就在原位出現，接受／拒絕沿用 `AiSuggestionBar`。

### 取捨與沒做

- 卡片上的「再試一次」只在失敗或取消時出現；已產生的建議要重試，用既有建議列的做法（拒絕後再交給 AI；原文被改過時有「讓 AI 重試」）。
- 預覽在單一 process 內；多 process 部署時，連到另一個 process 的 SSE 看不到片段（只會等到結束訊息），結果仍會出現在筆記。
- 離開筆記時進行中的 API 請求不會自動取消，結果仍會變成那篇筆記的建議。
- MCP 跑法沒有「列出待領取請求」的工具，請求等使用者的 Claude 經 runner 介面領取。

## AI 角色設定補完：審核規則、跑法狀態、本月用量（2026-10-31，`feat/ai-role-settings`，提案 §5.6、批 5）

業主「AI 下一步也要」。端點沿用 `/api/ai/roles`（`routes/aiRuntime.ts`、`services/aiRoles.ts`），不新增第二個 `/api/ai-roles`。

- **審核規則＝既有的 `actors.write_mode`**：`suggest`＝「先給我看（建議）」、`apply`＝「直接改（之後可以復原）」。`PATCH /api/ai/roles/:actor_id`
  可改 `review_rule`、`default_runtime`、`enabled`；每一項各自是一筆領域事件（`AI_ROLE_REVIEW_RULE_SET`、`AI_ROLE_RUNTIME_SET`、`AGENT_RUNNER_TOGGLED`），
  寫入走 `mutate` 的 `principal_admin`，所以直接改的內容仍進歷史、可復原。不能做的（API 沒有金鑰或模型）在寫任何一項之前就拒絕。
- **API 跑法永遠只能提建議**：回應帶 `review_rule_locked`（預設跑法是 API 時為真），畫面顯示「先給我看」並停用開關、寫一句原因；
  存的值仍保留（角色的 MCP 金鑰照它）。從「先給我看」改成「直接改」前畫面確認一次，說明後果（修改馬上進筆記、不等接受、可從歷史復原）；反方向不用確認。
- **只有擁有者、不收委派 token**：`GET`／`PATCH`／`PUT runtime` 先 `requirePerson`（403），再 `isWorkspaceOwner`；路徑 id 不是 uuid 回 400；
  body 不認識的欄位（含想直接傳 `write_mode`）回 400。
- **跑法能不能用從事實算**：API 沿用 `apiAvailability`；MCP＝有沒有未撤銷的角色金鑰（`mcpRuntime.availability`），「現在有沒有人回答」是另一件事（`answering`／`answerer_seen_at`：回答程式最後一次有動靜的時間 `agent_runners.runner_seen_at`（遷移 152）；2026-12 起不再與金鑰 `last_used_at` 取較晚者——別的用戶端用同一把金鑰做 MCP 呼叫不算回答程式有連上）。
  **這只影響顯示**：沒有「離線」或「從沒來過」的不可用狀態，MCP 角色的工作階段一律排隊（見〈加入 AI 角色只剩 API 與 MCP〉）。
- **本月用量**：本月（UTC）`agent_sessions` 的輸入／輸出 token 加總（回應的 `usage_this_month`）；金額只在「本月有 API 工作階段且每一筆都有價格」時給（價格是使用者在金鑰上自己填的），
  否則為 null、畫面不顯示金額。MCP 沒有金額。
- **沒做**：新增角色精靈沒改（已有）；本機沒有顯示 API 的「模型顯示名稱」（只存模型字串，要顯示得再用金鑰查一次清單）；`GET` 的 `spaces` 目前只有後端回，畫面仍用既有的名冊。

## 資訊欄「AI」分頁（2026-10-31，`feat/info-panel-ai`，提案 §5.3、批 7 的前半）

業主決定：要一個能「隨口問 AI」的地方，不用寫 `@ai` 進筆記；不另開側欄，放進筆記右邊的資訊欄當第 4 個分頁「AI」（手機另有筆記上方的底部面板，見〈手機上的 AI〉）。
**不改既有決定**：API 跑法永遠只能提建議；沒有預設模型；不新增全域 API key；模型 SDK 仍只在 `agentRuntime/api/`。

### 三個入口各管什麼（底層共用同一套 session、角色、跑法、工具、紀錄）

| 入口 | 用途 | 結果去哪 |
|---|---|---|
| 選字或 ¶ →「交給 AI」 | 對一段文字做一個動作 | 一則待審建議（替換那段文字） |
| 資訊欄的「AI」分頁 | 問問題、討論、找資料 | 回答留在分頁；要改筆記時才變成待審建議 |
| 內文的 `@ai` | 把 AI 叫進筆記做事，留下紀錄 | 回覆區塊（或建議） |

### 一則筆記的一段對話怎麼用現有的 session 表達（兩案比較，選 A）

- **A（採用）**：一次提問＝一個 `agent_sessions`，`kind='panel_chat'`（遷移 150 早就保留了這個值）。
  對話＝同一個人在同一則筆記上、尚未清除的 `panel_chat` sessions 依建立時間排列；新一則的 `parent_session_id` 指向上一則。
  優點：成本、用量、上限、取消、逾時、session token、工具稽核、`<previous_runs>`（#1053 的執行摘要）全部不用另寫；`request_id` 的冪等語意（網路失敗後重送同一個問題不會問兩次）原樣沿用；不增加表。
  代價：「一段對話」沒有自己的 id，是查詢的結果；每一則回答都是一次獨立的模型呼叫，前面的問答由伺服器每次重新帶進去（最近 8 則完成的往返）。
- **B（不採用）**：新增 `ai_conversations`／`ai_messages` 表。對話會有穩定 id，可以分享或命名，但要重做用量、取消、逾時與稽核，
  而且「這是不是 AI 做的事」會有兩個來源。目前沒有需要對話本身有 id 的功能；若之後要多條對話或分享，再從 A 遷移（`parent_session_id` 已經把序列存下來了）。
- **存哪裡**：`agent_sessions`（遷移 154 加 `scope_node_ids`、`scope_tag_ids`、`chat_cleared_at`）。跟著筆記與提問者，不跟裝置，所以換裝置或下次打開都在。
  這些欄位是顯示與帳務用的事實，不是領域事件：不同步、不復原。`AGENT_SESSION_STARTED`／`ENDED` 仍照 session 的規則記一筆（只有 node_id 與 kind，不含問題文字）。
- **清除這段對話**（輸入框的 `/clear`，或「＋」選單；業主 2026-12-24：不再放一顆按鈕佔一列。沒有 AI 可以回答時沒有輸入框，才在標題列放圖示按鈕）：`DELETE /api/ai/panel-chat/:nodeId` 只設 `chat_cleared_at`（session 與用量留著，帳要算得清楚）；之後的提問不接這些 session、模型也不再看到。
  有回答還在寫時拒絕（`chat_busy`），要先按停止。清除只影響自己的對話。
  清除在同一個交易裡記下請求的冪等鍵：回覆遺失後用同一把鍵重送，回「已做過」，不會把清除之後新問的也清掉；被拒絕時鍵不算用掉。

### 契約

- `GET /api/ai/panel-chat/:nodeId/roles`（誰能回答、各跑法現在能不能用與原因；和「交給 AI」同一份角色邏輯 `handToAiRoles`，但**唯讀的人也能問**：他們要的修改只是建議，要有編輯權才能接受）。
  `GET /api/ai/panel-chat/:nodeId` 讀對話；`POST /api/ai/panel-chat` 提問（`request_id` 冪等）。串流沿用 `GET /api/ai/selection-actions/:id/stream`，多了 `step`（正在讀〈某筆記〉、搜尋）與 `restart`（工具回合結束，前面串的不是答案）兩種片段。
- **誰能問**：必須是人（不是 token）、能讀該筆記、是這個 AI 的擁有者（`mayDirect`，和 `@ai`、交給 AI 相同）、AI 在該空間有編輯權。
  設成「API 只做小動作」的角色不接對話（`runtime_not_allowed`），畫面會先在跑法清單看到原因。
- **範圍**：預設＝目前這則筆記（不存）。`@` 加進來的筆記與標籤存在該則提問上；筆記必須是提問者讀得到、**同一個空間**的（session token 一次只到一個空間，`scope_other_space`），標籤要看得到；最多 8 個。
  標籤展開成它底下最近編輯的筆記，整個提問最多帶 20 則（沿用 harness 的上限）。讀取一律過「提問者的讀取範圍 ∩ 角色權限 ∩ AI 是該空間成員」（harness `gatherNodes`），不另判斷。
- **出處**：只列 session 紀錄裡「讀過」的筆記（一開始帶進提示的筆記，加上工具呼叫讀的），而且提問者現在讀得到。回答裡的 `[[標題#^區塊id]]` 只有在該筆記真的讀過、而且真的有那個區塊 id 時才附上區塊，
  否則只列筆記，不假裝有依據。
- **AI 要改筆記**：session 的 `write_mode` 固定是 `suggest`，`updateNode`／`suggestEdit` 一律變成待審建議（既有的 `services/aiSuggestions.ts`），其他領域事件被 spine 擋下。
  回答下方顯示「提了 N 處修改」（來自該 session 的建議項目），可以「全部接受」「全部捨棄」（走既有 `/api/ai-suggestions/:id/accept|reject`，接受前先儲存筆記），或「到筆記裡看」捲到筆記頂端既有的建議列。
  訂閱／MCP 跑法的 `finish()` 對 `panel_chat` 一律把回答存在 session（`reply_markdown`），不管角色設成直接改還是建議：這不是 @ 回覆，不會寫進筆記。
- **「放進筆記」不走待審**：這是擁有者自己對自己的筆記做的編輯（他按了、他看到了內容），不是 AI 的寫入。所以走一般的草稿寫入（`drafts.editText`／編輯器游標），像打字一樣自動儲存、進版本歷史、可以復原；
  待審建議是給「AI 自己想改」的把關，用在這裡只會多一道沒有意義的確認。可以只選回答的一部分放進去；游標一直沒放進文字裡（還在最前面且沒有焦點）就放在文末。
  放進去前只做一件事：`lib/aiAnswerForNote.ts` 的 `aiAnswerForNote` 把 `$$` 公式的開頭與結尾各自搬到獨占一行（搬法與面板顯示共用 `lib/aiAnswerMath.ts` 的 `tidyAnswerFences`）；不改公式內容、不碰程式碼、不補任何字元（沒關上的 `$$` 區塊**不**補結尾，整段原樣放進去：結尾由模型說了算）。
  搬完用筆記真正的解析器（`parseExportTree`：GFM、math、wikilink）整體驗一次，任何一項不過就整段原樣放進去：搬完的文字裡每個 `$$` 區塊都在這段文字裡關上；接在後面的各種筆記內容（段落、標題、清單、引言、程式碼圍欄、`$$` 區塊、表格、行內公式，分別「隔著分隔線」與「緊接在後」兩種接法）讀起來和單獨讀、或接在原樣的回答後面讀一樣。超過 12,000 字也原樣放進去。游標之後實際有什麼，編輯器知道、這裡不知道，所以用一組有代表性的後文驗；「游標落在使用者自己沒關的 `$$` 公式裡面」不處理。「複製」與伺服器端（@ai 回覆、接受建議、MCP 工具）寫進筆記的文字不經過它。
  復原＝把剛放進去的那段文字拿掉，只有它還原封不動在原處才做，之後被改過就保留現況並說明，不假成功（版本紀錄仍可回到先前的樣子）。
- **回覆裡的 `$$` 公式（只影響畫面）**：模型常把公式寫成 `$$\begin{aligned}` … `\end{aligned}$$`，`$$` 和公式同一行；remark-math 要求 `$$` 各自獨占一行，所以從那裡到文末整段會讀成一條壞公式、印成紅字。`AiAnswer` 畫之前用 `lib/aiAnswerMath.ts` 的 `aiAnswerMath` 把 `$$` 搬到獨占一行（清單項目、引言裡的公式保留它們的縮排與 `>`），沒關上的公式在下一個空白行結束。不碰程式碼、行內程式碼、單個 `$`、單行 `$$ a=b $$`。畫面以外：存下來與「複製」的都是原文；「放進筆記」見上一條。
  下列情形整段原樣畫出（不比不整理更紅）：回答超過 12,000 字（解析器讀得慢，不整理）；整理後筆記的解析器讀不到接在回答後面的東西、而原樣讀得到（先用同一條 remark 鏈驗一次）；還在串流、沒關上的最後一條公式（後面還沒有空白行），只那一條維持原樣。整理後再跑一次不變（測試與性質測試證明的範圍內）。
- **沒有跑法時**：分頁說明原因（無角色、角色關著、沒有金鑰…沿用設定頁 `useRuntimeText` 的白話），並有「打開 AI 設定」：AI 不能寫這則筆記的空間時開那個空間的頁面，其他開設定 › AI；只有 AI 的擁有者能交派時不給按鈕（別人的設定頁改不了這件事）。哪一頁由 `lib/handToAi.ts` 的 `noRoleFix` 決定。離線時說需要連線。
- **載入**：分頁的程式（`components/infoAi/`）在點到「AI」分頁時才載入，不在開機 JS 內。預設分頁：筆記沒有標籤、功能、段落標題、關係時預設開「AI」，擁有者自己點過的分頁照舊優先。

### 取捨與沒做

- `@` 的選單用 `rankByTitle`（和 `[[` 同一個排序）自己畫一個小清單，沒有直接重用編輯器的 CodeMirror 補完元件：那個元件綁在編輯器的文件與游標上，輸入框是一般 `<textarea>`。
- 回答用純文字顯示（保留換行，`[[連結]]` 去掉括號，出處另列在下面），沒有排版 Markdown；「放進筆記」放進去的是原始 Markdown。
- 串流片段只存在跑這個請求的 process 記憶體（和「交給 AI」相同）；多 process 部署時另一個 process 看不到片段，只會等到結束訊息，回答仍會在結束後讀出來。
- 自動觸發（AI 自己決定回答）、計畫門檻、AI 留言不在這批。

## AI 中立：任何服務都能接（2026-11-01，`feat/ai-vendor-neutral`）

業主決定：Onden 的 AI 是中立的，介面、文件、程式註解與設定都不出現商家或產品名；「不要預設模型」。

- **稱呼**：繁中 AI 不再翻成特定品牌；`aiVendorNames.guard.test.ts`（前後端各一）守住產品程式、字串檔、`.env.example`、
  `docs/self-host/`、`changes/`。唯一例外是 `services/agentRuntime/api/protocols/`，由 catalog 入口 `ai-protocol-client` 指出。
- **協定轉接層**：`protocols/` 對外是 `ProtocolClient`（`turn`、`listModels`）。兩種格式：`/v1/messages`、`/v1/chat/completions`；
  不再用任何模型 SDK，工具迴圈由 `api/run.ts` 自己跑（`MAX_TURNS`、`assertMayContinue`、token 上限沿用）。
  新增格式＝加一個轉接檔並列入 `protocols/index.ts`。
- **金鑰屬於一個服務**：`ai_credentials.base_url`＋`protocol`（新增時自動偵測 `{base}/models` 的形狀，偵測不出來才請使用者選）。
  模型清單只來自服務即時回傳。價格是使用者在金鑰上自己填的每百萬 token 價格（可留白，留白就只顯示 token）。
- **上限以 token 為準**（`agent_runners.monthly_cap_tokens`）。舊的美元上限遷移時以最貴舊價格保守換算。
- **網路搜尋**：服務的模型清單回報支援才提供開關，不用模型名稱判斷。
- **環境變數**：`ONDEN_AI_BASE_URL_OVERRIDE`（舊名 `ONDEN_ANTHROPIC_BASE_URL` 仍讀）把所有金鑰導向同一個服務，測試用。
- 遷移：`156_ai_any_service.sql`；既有金鑰補上當時固定的網址與格式，已存的金鑰與角色設定照樣能用。
- 伺服器會連使用者填的網址（包含本機網路上的模型伺服器）；只有工作區擁有者能新增金鑰。


## 加入 AI 角色只剩 API 與 MCP（2026-11-01，`feat/ai-vendor-neutral`）

業主決定：跑法只剩兩種。原本的 `subscription`（執行程式用角色金鑰長輪詢 `/api/mcp/sessions/pending` 領工作）本質上就是一個自動跑的 MCP 用戶端，併進 `mcp`。

- `RuntimeKind` 只有 `api`、`mcp`，沒有 `subscription` 的跑法檔案。遷移 `157_ai_runtime_api_or_mcp.sql` 把角色與 session 的 `subscription` 轉成 `mcp`，
  金鑰、排隊中的 session、`runner_seen_at` 都保留；領工作的 `pending`／`claim` 只看 `runtime <> 'api'`，已在跑的 runner 不用改。
- 沒有「離線」或「從沒來過」的不可用狀態：mcp 的「上次來」是 `answerer_seen_at`（`runner_seen_at`：成功輪詢 `pending`、領題、回報進度、查狀態、交回結果，每 10 秒最多寫一次），設定頁與筆記面板都用 `answererConnected`（`@onden/markdown`，2 分鐘）判斷有沒有回答程式連著。
  `chooseRuntime` 沒指定 `wanted` 時，mcp 一律排隊等用戶端來領；指定 `wanted`（「這次用…」）時，mcp 必須現在可用（有未撤銷的金鑰、角色未停用），否則回 `runtime_unavailable`。
- 前端「加入 AI 角色」兩個選項：API（選金鑰、模型、token 上限；建好後直接設成 API）、MCP（發金鑰，顯示一次）。兩者都設 @名稱並啟用。
- 自動領工作的做法：`docs/self-host/ai-client-on-a-machine.md`；程式是 `packages/ai-answerer`（2026-11-15 起取代手寫輪詢腳本）。AI 命令列工具一律被關起來執行（無內建工具、不讀個人設定、空資料夾、只用 session 金鑰連 Onden 的 MCP），旗標由 `adapters/safety.guard.test.ts` 鎖住。
- 桌面版的「用這台電腦上的 AI 回答」按鈕（2026-11-15）：設計見 [desktop-ai-answering-2026-11-15.md](../architecture/proposals/desktop-ai-answering-2026-11-15.md)；連線碼只存在桌面版的加密儲存，網頁只能經 `window.ondenDesktop.ai` 那幾個動作要求開／關。


## AI 建議多一個「比較」看法（2026-11-02，`feat/text-compare`）

筆記上方 AI 建議列多一個「比較」：左邊目前內文，右邊（手機是單欄）套用全部建議後的內文，每一處可接受／退回。筆記內的既有顯示照舊。

- 元件是共用的 `components/compare` 的 `TextCompare`（契約在 `comparePlaces.ts`）。它**只顯示**：不改文件、不用 `acceptChunk`。每一處的按鈕由呼叫者給（`placeActions`）。
- 「處」不靠重新 diff 猜：`lib/aiSuggestionCompare.ts` 依 `layoutSuggestions` 的 `Place` 自己切（replace 換掉段落、delete 連同後面的空行拿掉、insert 接在段落後，與伺服器 `applyItems` 同一種切法），
  經 `diffConfig.override` 交給比較元件，所以畫面上一處＝一則建議。同一段落上的兩則建議合成一處、一起決定；comment 不改文字，不在比較裡（仍在建議列）。
- 按鈕呼叫 `lib/aiSuggestionCompare.ts` 的 `decidePlaces`（對 `useAiSuggestions` 的 `decide` 一個建議一次，第一個被拒就停）：伺服器答應前只是處理中（按鈕停用），失敗保留原狀，成功後重讀清單，畫面才少一處。這是預覽：實際寫入以伺服器的 `applyItems` 為準（例如伺服器會保留段落原有的 `^id`，預覽不顯示這點）。

## 接受建議要得到 AI 送出的原文；審核卡片只列還沒決定的（2026-11-11，`fix/ai-suggestion-apply-and-card`）

- 一處（段落）的 `new_text` 現在帶著「它在新版後面接的分隔」（`text + after`，`aiSuggestionBlocks.ts` 的 `encodeUnit`／`decodeUnit`）。
  全部接受＝新版逐字；部分接受時每個區塊的分隔來自它所屬的版本，不會替別的區塊補空行、也不會把緊密清單拆成鬆散清單。
  最後一段沒有後面的分隔，存的是裸文字，套用時退回它所接的原段落的分隔（舊資料同樣）。對前端 `suggestionsForNode` 會去掉分隔，畫面看到的字不變。
- 什麼算「一處」：段落的字、縮排、硬換行（行尾兩個空白）不同；或同一段後面的空行出現／消失（清單緊密↔鬆散、標題後加空行，即使畫面看不出差別也寫進去，因為全部接受要得到 AI 的原文）。
  一個空行改兩個空行、單行行尾一個空白、筆記最前最後的空白不算。只改間距的處前端寫「只改了這一段前後的間距」，只改縮排或行尾的處寫「只改了這一段的縮排或行尾」（由伺服器在每一處的 `change` 欄位說，前端不自己推）；不畫成「X → X」。
  AI 送來的換行字元改成筆記原本的（CRLF 筆記維持 CRLF）。接在筆記最後一段之後的第一個新段落，自己帶著它前面的分隔（最後一段沒有可比較的分隔）。
- 一處一處接受（與全部接受同一條路）：筆記還是「AI 讀到的文字＋這份建議已接受的處」時，寫入「已接受的處＋這次選的處」套在 AI 讀到的文字上，逐字照提案。
  使用者之後改過筆記時，不做文字三方合併，而是在**目前的筆記裡找到每一處**（`aiSuggestionBlocks.judgeOnNote`：依順序對位，再配搬動的段落），
  套在目前筆記上存一次（存的文字就是鎖內讀到的內文加上這幾處，沒有東西要合併，所以沒有「合不起來就逐處存」的退路）。重複的段落（多條分隔線）不會對錯份。
  使用者改過或刪掉的那一段＝`stale`、不寫入（包含同一段裡改了別的行，例如長的程式碼區塊；以前逐行合併有時併得進去）。
  接受時寫進去的段落，和 AI 讀到的文字裡沒動到的某段字一樣、筆記裡的份數不夠兩邊分時，那一份算接受寫的，另一份算使用者改過（`stale`）；
  否則後接受的刪除會刪掉剛接受的 AI 段落。這個判斷只用在不讓原段落被刪掉或改寫；新段落寫在哪裡仍照原段落的位置排。
  代價：使用者改寫或刪掉 AI 寫的那一份、留著原本那段時，刪除或改寫原本那段也回 `stale`。
  只多了或少了 `^id`、或行尾空白的段落仍是同一段，寫入時留下筆記現在的編號（新內容結尾是程式碼、公式或表格列時，編號另起一行）。
  版本歷史因此少一種版本：以前接受時送出的是「只有 AI 改動、沒有使用者後來改動」的整份文字，它會另存成一個版本；現在送出的就是存下的內文，沒有那一筆。
  要插在使用者整段改寫之處後面的新段落，放在使用者寫的字之後。
  改過的筆記上，全部接受與逐處接受（或不同的接受順序）多數相同，但仍可能差在：段落間多或少一個空行、使用者改動旁連續的相同分隔線多一條或少一條、
  AI 新段落排在使用者寫的那段前面或後面（順序不同）、重複段落很多的筆記裡哪一處算「已改過」。使用者寫的字不會少。
- 每一處在目前筆記的位置由伺服器回傳（`place`：它現在是哪一段，已接受的處改寫了錨點段落也找得到；`null`＝找不到或使用者改過，前端列成「已改過」；`text` 是空字串＝筆記開頭）。
  改寫與刪除的 `place` 和接受時寫不寫入是同一個函式（`judgeOnNote`）的答案；新增的段落指的是寫在哪一段後面。註解不改文字，仍跟著它說的那一段。前端不再用 `base_text` 自己搜尋。
- 清單項目或引用後面直接接的文字（lazy 行）：提案自己這樣寫就照寫（儲存的文字帶一個看不見的記號 `LAZY`，只存在內部）；補空行只在部分接受後兩段變成新鄰居、而提案裡它們本來不相鄰時，
  並且筆記自己沒有這種寫法時才做。補的空行用筆記原本的換行。只改縮排或行尾的處，編輯器的卡片寫「只改了這一段的縮排或行尾」；只改間距的處，編輯器與對照檢視都寫「只改了這一段前後的間距」（對照檢視把它列在文字比較下方，不畫兩份相同文字）。
- 先接受搬動的新處、再接受刪除原處：`^id` 在新處先不寫，原處刪掉時寫回；同時接受兩者時直接留在新處（原處已刪，沒有重複）。要不要暫時不寫，只看它搬出的那一段還在不在（`settleMove`）；
  筆記裡別的段落帶同一個 `^id` 不算，所以重複的 `^id` 全部接受和逐處接受寫得一樣。
  使用者把原處的 `^id` 拿掉了，新處就留著它。搬過去的那一份在筆記裡帶不帶 `^id`，不能看「有沒有一段字長得一樣」（筆記會有重複段落）：
  兩種寫法各對一次，取能讓筆記順序上對到較多段的那個。原處被使用者改掉後，「刪除原處」因此回 `stale`，不會刪到剛搬好的那一份；重複段落很多的筆記仍有少數例外。
- 段落搬位置（兩版順序不同）：搬走的那段是「原處刪除＋新處插入」兩處，因為一處只能說出內容、不能說出順序。插入一律接在新版中它前面「沒動的」那一段後面。
  只接受新處、不刪原處時，新處的 `^id` 不寫（一個 id 只屬於一個區塊）；開頭新增的段落落在前言（frontmatter）之後。
- 刪掉兩個區塊之間的區塊後，若剩下的分隔是單一換行會讓兩段併成一段、或讓文字變成上方清單項目／引用的延續行，套用時補一個空行（最小限度，保持區塊分開）；兩段在原筆記本來就相鄰時分隔照舊。
- 收件匣的 `AI_SUGGESTION_CREATED`：只在它的建議還有 pending／stale 的處時列出（`inboxQueue.suggestionStillWaitingSql`，以事件記的 `suggestion_id` 找，不需要新索引）；全部決定完自動離開，不需要為它寫 `event_reviews`。stale 的處由人「忽略」（reject）結掉，`rejectSuggestionItems` 接受 stale。
  前端在決定之後經 `aiSuggestionsBus` 讓收件匣重讀。審核卡片的動詞走 `eventVerb`，找不到時退回 `eventTypeLabel`，不再顯示事件代碼。
- 尚未做：審核卡片沒有「全部接受／全部退回」，也不顯示改了什麼；逐處決定仍在筆記內。要不要在卡片上做是介面決定，另議。


## 設定 › AI（擁有者 2026-11-10，`feat/settings-ai-page`，第 1 步）

業主決定：AI 的金鑰、AI 角色精靈、連線碼、統計不再藏在「設定 › 空間與成員」裡，搬到獨立的「設定 › AI」頁（左欄「工作區」，排在「空間與成員」後面，AI 本身的設定只有擁有者看得到，AI 模組關閉時仍在，因為它就是打開 AI 的入口；其他人在這一頁只看到自己的「在外部 App 開始」，見下一段）。資料表本來就把金鑰（`ai_credentials`）和 AI 身分（角色上的 `api_credential_id`、`api_model`）分開，所以**不動資料表、不做 migration**。分兩步：第 1 步＝新頁面、舊入口先留；第 2 步＝「空間與成員」改版並拿掉舊入口。

- **連線與 AI 身分分開**。連線＝一把 API 金鑰，或一組連線碼（`agent_tokens`，屬於一個 AI）；AI＝用某條連線的那個角色。連線不見了（金鑰被刪、或沒選過）的 AI 仍在，頁面顯示「停用中」＋原因＋「換連線」。目前沒有「停用金鑰」狀態，只有刪除（撤銷）；要加停用得動資料表，這次不做。
- **一個 AI 一張卡（2026-12-23，`fix/one-card-per-ai`）**。擁有者在手機上看過這頁後說：「連線碼很不直覺」、「而且這應該算 bug」、「連線碼能用但 AI 角色用不了這個連線碼」。
  **擁有者說的只有這三句；下面的版面與用詞是實作者照這三句做的，不是擁有者逐項決定的。**
  - 原因：一組連線碼給兩種能力（自己的 AI 程式用 Onden 的工具；回答程式來領在 Onden 裡問的問題），卡片只看後者，而且舊版在兩個以上時把同一個 AI 畫兩次（「連線」一次、「你的 AI」一次），兩邊說法相反。回答那條路本身沒有壞：`aiPresence.integration.test.ts` 兩種用法都端到端問過。
  - **伺服器是兩件事的唯一來源**：`program_used_at`（`GET /api/ai/roles`：這個角色任何連線碼最後一次被用的時間，含已撤銷的；每題的 session 金鑰不算；回答程式的輪詢也是用連線碼，所以也算）與 `runtimes[].answering`／`answerer_seen_at`（現在有沒有東西能回答：API＝跑得起來；連線碼＝回答程式 2 分鐘內來過，規則在 `@onden/markdown` 的 `answererConnected`）。提問面板的角色清單與 `@` 清單（`mentionables` 的 `answering`）用同一個判斷。
  - 頁面只有一種排法：每個 AI 一張卡，兩行「在 {名字} 的 App 裡問」「在 Onden 裡問」各帶狀態（`settings/ai/AbilityLines`）；連線碼屬於唯一一個 AI，只在它的卡上管理（怎麼把這個 AI 接進來／連線碼弄丟了？做一組新的／中斷連線，中斷前仍先確認；多組碼在卡內逐組列出）。API 金鑰可能多個 AI 共用，有金鑰時才另外列一區。只有一顆「新增 AI」（新金鑰從它裡面加，「先不給誰用，只存起來」仍可選）。`aiPageLayout` 的三種版面與「已連線／目前沒連線／等它連進來」膠囊刪掉。
  - 「做一組新的」只發碼，不改 AI 跑在什麼上面；新碼跟任何新金鑰一樣一律要可寫，能做什麼由空間決定（2026-12-30 起不再沿用舊碼的唯讀）。舊碼照舊有效、唯讀的仍是唯讀，要停由擁有者按中斷。
  - 回答那行是「還不行」時：桌面版直接是「讓這台電腦回答」（替這個 AI 發一組碼交給桌面版；一次只能替一個，換之前先確認，並中斷前一個在這台的碼），瀏覽器裡是畫面上的步驟；另一條路是「改用 API 金鑰」。
  - 問之前就說：提問框上方、`@` 清單、尚未送出與排隊中的 `@` 卡片都用同一句「這個 AI 的回答程式最近沒有連上…」，仍然可以送出（排隊等回答程式）。這句只給跑在連線碼上的 AI：跑在 API 上的 AI 沒有回答程式，`mentionables` 對它一律給 `answering: true`；API 跑不起來時送出由 `chooseRuntime` 回 `runtime_unavailable`，原因在設定 › AI 的卡上。
- **一個 AI 一列（2026-12-29，#3868）**。擁有者原話：「然後我現在會不知道要按哪個按鈕」。上一條的兩行狀態、卡片上的按鈕與「怎麼接」改成下面的版面（上一條的伺服器事實、發碼與中斷的規則不變）：清單一個 AI 一列，一句狀況，最多一顆按鈕，就是修好它的那一步，由 `settings/ai/model.ts` 的 `situationOf` 一處決定（順序：連線不見 → 暫停 → 不在任何空間 → 跑法不能用 → 沒開回答程式 → 可以用）。點列進 AI 頁（`AiEditor`：同一句與同一顆、「可以做什麼」、名字、連線、暫停、刪除）；連線與名字各再進一層（`AiConnection`、`AiName`）。「怎麼把這個 AI 接進來」與「連線碼弄丟了」併成「再連一個程式」（發新碼並顯示步驟）。`@名稱` 只在名字頁；「誰在回答」那一行在 AI 頁。空間與成員的 AI 詳情沒改。
- **金鑰先「測試」才能儲存**：`POST /api/ai/credentials/test`（未儲存的金鑰）與 `POST /api/ai/credentials/:id/test`（已儲存的）回格式與該金鑰回報的模型清單；失敗分「金鑰不被接受」（`credential_rejected`）與「連不上」（`service_unreachable`）。模型只來自這份清單，沒有預設模型，整頁不出現廠商或模型品牌名（`aiSettingsPage.guard.test.ts`）。
- **第一條連線自動建 `@ai`**：`POST /api/ai/roles`（`services/aiSetup.ts` 的 `setUpAi`）在**一個交易**裡依序呼叫既有的領域操作——存金鑰（要的話）、`createActor`、`configureRunner`、`setRoleRuntime`、`setRunnerEnabled`、`mintToken`（連線碼）——任何一步被拒就全部回滾，不會留下沒有連線的 AI 或沒人用的金鑰。查服務（偵測格式）在交易之前，不佔事件鎖。`@ai` 被用了就取第一個沒被用的 `ai2`、`ai3`…（自己指定的代號撞名則回 `handle_taken`，不默默改）。新 AI 一律「先給我審」（`createActor` 本來就讓 agent 從 `suggest` 開始）。前端在建好 AI 後用 `changeModuleImport("ai", true)` 把 AI 模組打開。
- **新 AI 不加入任何空間（擁有者 2026-12-11：「不自動加入任何空間」；取代 2026-11-10「空間跟著讓 AI 讀」與 2026-11-11「第一次建立的 AI 要給可編輯」）**：`setUpAi` 不寫任何 `space_members`，任何流程（第一次使用、新增連線、新增 AI、換連線）都不把 AI 放進空間。理由：外部測試發現新 AI 自動進了每個開放給 AI 的共用空間（含擁有者不在的、別人的空間），而且是可編輯；AI 能讀哪些筆記是安全邊界，要擁有者逐一空間確認。擁有者在 AI 的列或頁按「把 {名稱} 加進空間」（到 AI 頁的空間列，同一個 `useStandingWriter`／`setMember` 寫入路徑）並選「可看／可編輯」。在那之前 API 跑法回 `no_space`（那一列顯示「不在任何空間」＋上面那一步），連線碼讀不到任何筆記。`POST /api/ai/roles` 的回應不再有 `joined_space_ids`（沒有呼叫端讀它）。舊的自動加入留下的成員列不動（沒有資料遷移）。`aiSetup.integration.test.ts` 與 `AiSettings.test.tsx` 鎖住這點。
- **空間權限只有一份元件與一條寫入路徑**：`settings/ai/standing.tsx` 的 `useStandingWriter`（`setMember`＋復原提示）與 `StandingCell`（一個空間一列；「不在」就是這個 AI 讀不到）。這次接「AI 看各空間」（編輯 AI）與「空間與成員」原本的「人看各空間」；第 2 步「空間看各 AI」直接用同一個 hook 與 cell，不另寫。`PermissionControl` 也搬到 `settings/ai/`。
- **AI 讀不讀得到一個空間只看成員資格（擁有者 2026-12-30：「都拿掉」，取消空間開關「AI 可以讀」）**：見 [spaces.md](../architecture/spaces.md)「對外輸出與能力開關」。升級（migration 364）把沒開它的空間裡的 AI 成員資格拿掉，並為每個已知的 AI × 關著的共用空間寫一筆移除，讓另一台「剛把 AI 加進去」的裝置合併後也取較嚴的一邊（`aiReadsAsMemberTwoNodes.integration.test.ts`）。
- **舊入口先留著但同一批元件**：「空間與成員」的金鑰區塊改用同一組金鑰卡與新增表單（含「測試」），上方加一行提示與「前往 AI 設定」；連線碼、`FreshKey`（只顯示一次）、AI 統計（`AiActivity`）、暫停（`toggleMention`）、`ApiSettingsFields`／`ApiRuntimeSetup`／`AiRoleStatus`／`HelperMention` 都搬到 `settings/ai/` 並由舊位置 import。加入 AI 角色精靈暫時保留（第 2 步一起拿掉）；它用同一個 `createAiWithConnection`（`setUpAi` 一個交易，唯讀連線碼用 `key_access`）建角色，建好才逐一放進擁有者挑的空間，某個空間失敗時留在畫面上、重試只補空間。
- **API 契約**：`GET /api/ai/roles` 的 `api` 多了 `credential_id`（只回還有效的金鑰；金鑰名與末四碼不變）；新增 `/credentials/test`、`/credentials/:id/test`、`POST /roles`。型別在 `@onden/contract` 的 `ai.ts`（前端 `aiRoleInfo.ts` 用它，不再各寫一份）。呼叫端只有 `packages/frontend`（瀏覽器版 browser-app 與 MCP 都不呼叫這些路徑）。
- **第 2 步（之後）**：「空間與成員」每個空間改「成員｜設定」分頁，用 `useStandingWriter`／`StandingCell` 畫「空間看各 AI」，並拿掉舊的金鑰、精靈、連線碼、AI 詳情入口。


## 在外部 App 開始（擁有者 2026-12-30，issue #3924）

筆記的「⋯」可以把筆記交給另一個 App：打開它的連結放好一份草稿，或只複製草稿文字；人在那邊按送出才開始。Onden 不執行程式、不存對方的鑰匙、不送請求。

- 打開方式是一張表（`lib/startElsewhere.ts` 的 `START_WAYS`：T3 Code、自訂連結、只複製文字）。每一列只回答「給這篇筆記和這份設定，要打開哪個連結（或改用複製）」；選單、設定、偏好不認得個別工具，多一種工具＝多一列。
- 草稿不提任何工具名，只寫筆記 id 與網址：AI 用自己的 Onden 連線讀，權限照舊。
- 自訂連結要有 `{prompt}` 與協定；`javascript`、`data`、`vbscript`、`file`、`blob` 一律拒絕（`urlSchemes.ts` 的 `isAppLink`），存的時候（前後端）和按下的時候都查。
- 哪些空間出現、怎麼打開是每個帳號自己的偏好 `startElsewhere`（`lib/startElsewherePref.ts`；按空間合併的規則在 `lib/datedMarks.ts`，與 `aiAnswerer` 共用），所以設定 › AI 對成員也列出，只能看的成員也能按。認不得的打開方式（較新版寫的）不出現動作，也原樣保留。
- 沒裝 App 時瀏覽器沒有反應，按下後的提示給「複製文字」，T3 Code 另附網頁版連結；都不自動打開。

## 面板的「誰來回答」記住上次的選擇（業主指示：「AI 使用者記住使用者正在選誰」）

- 現象：輸入框上方的「誰來回答」選擇器，換一則筆記、關掉再開面板、重新整理後都跳回清單第一位。原因：選擇只放在 `useNoteChat` 的元件狀態，換筆記的重設還明寫 `setPick({})`。
- **擁有者說過的只有**：要記住使用者正在選誰、不要每次切回來都變成第一位。**以下都是實作者的選擇，擁有者還沒表態**：跟著帳號（跨裝置同步）、每個空間各記一筆、最多 200 筆、
  「記住的那位暫時不能回答就暫時顯示第一位可用的、偏好不改寫」、「完全不在清單才忘」、忘記標記留一個月。要改以這些為準回頭談。
- 現在存成帳號偏好 `aiAnswerer`（`components/infoAi/answererPref.ts`，走 `createAccountPref`，與 `captureDestination`、`reviewScope` 同一套；不新增儲存機制或 migration）。
  值是「空間 id（uuid）→ `{ roleId, runtime?, at }`」：**每個空間各記各的**，因為各空間能用的 AI 清單不同，A 空間的選擇不會套到 B 空間。跟著帳號：同一個人換裝置也看到同一個選擇；
  本機副本照 `accountStorage` 分帳號，登出／換帳號不互相看到。內含 id，臨時工作階段讀成「沒設過」。後端驗形狀：空間鍵與 `roleId` 是 uuid、`runtime` 只能 `api`／`mcp`、最多 200 筆。
- **逐空間合併**：用 `createAccountPref` 的 `merge`，每筆帶設定時間 `at`，同一個空間取較晚的、不同空間各留各的，所以兩台裝置各改不同空間不會互相蓋掉。
  「忘記」一筆寫成 `roleId: null` 的帶時間標記（留一個月），否則合併會把另一台較舊的副本又帶回來。標記一個月後丟掉，所以帶著四十天前舊選擇的離線裝置回來，舊選擇會復活，下次打開該空間的筆記時（清單已載入、已同步）若那位仍不在清單就再被忘掉。
  `at` 取自各台裝置自己的時鐘：讀入與合併時，比「現在」晚超過五分鐘的當作現在（快的時鐘贏不了太久），後端拒絕比現在晚超過一天的值；同一個時間的兩筆以 AI 的 id、再以跑法的字串比較決勝，所以合併與先後順序無關（交換律、結合律、冪等都有測試）。
- 記住的只是「心願」，不是授權：實際回答的人仍從**這則筆記**的 `GET /api/ai/panel-chat/:nodeId/roles` 清單挑（`chooseTarget`），送出時 `POST /api/ai/panel-chat` 後端也重新驗證角色與範圍。
  AI 能讀到什麼（提問範圍的 chips）與此無關，不受記住的選擇影響。
- **什麼時候才忘掉**：只有「該筆記的清單成功載入、非空、而且那位 AI 完全不在清單裡」（已刪除、不在這個空間）才忘，並且要等偏好同步到伺服器（`settled`）之後，
  否則這台舊的本機副本會蓋掉別台裝置較新的選擇；這是沒有點擊的寫入，資料庫還在等另一台裝置的筆記時也不寫（`waitingForJoin`）。
  「在清單裡但此刻不能回答」（被關掉、本月用量到上限、沒有權杖、這個空間不能寫）**不忘**：這段時間畫面顯示第一位可用的 AI、偏好不動，恢復後自動回到記住的那位。替補的那位用**它自己**的預設跑法（可用的那種），不沿用記住那位選的跑法；記住的那位可用、只是記住的跑法此刻不能跑時，也落到他能跑的跑法，偏好不改寫（`wishFor`）。清單是空的、載入失敗、離線都不忘。

## 手機上的 AI：筆記上方的底部面板；對話的版面與用詞（業主 2026-11-15，`feat/note-ai-phone-sheet`）

業主在 400px 手機上用過資訊欄的「AI」分頁後決定：手機上問 AI 不該要離開筆記（資訊畫面會取代筆記內容，每問一次就得切過去再切回來），而且那個分頁看起來沒做完。

- **一個對話元件，兩個框**。`components/infoAi/NoteAiConversation.tsx`（誰回答、對話、空白開頭、AI 會讀的內容、輸入框）是唯一的對話畫面；對話狀態由框擁有（`useNoteAi`），框只決定放在哪裡：
  資訊欄在筆記旁邊時＝右欄的「AI」分頁（`InfoAiTab`）；手機（`useIsMobile`，≤900px）用頂列的 AI 鈕開底部面板（`PhoneAiPanel`），只有這一個入口：從右邊打開的「有關」沒有 AI 分頁（擁有者 2027-01-01）。對話仍是同一段伺服器端對話（每則筆記一段），換寬度後同一批問答都在。
- **面板三種高度**（`lib/notePhoneAi.ts` 只記這個；程式碼首次打開才載入，開機只有頂欄按鈕與 `NotePhoneAiHost` 的殼）：
  - 一列（bar）：貼在底部導覽或編輯器格式列上方。直接在這列輸入、送出問題，與半版共用草稿和提問範圍；空白時提示等待狀態或上一則回答的開頭。點 ✦ 或往上拖才展開半版。筆記仍可捲動、編輯。這一列只在這次造訪這則筆記打開過面板後或有回答在等時出現。沒有等待中的回答時可用 ✕ 隱藏，再點頂欄按鈕叫回來。
  - 半版：約半個螢幕，上面的筆記看得到也能捲；往下拖＝一列、往上拖＝全版（拖曳在 `ui/SheetDock.tsx` 的 `SheetDockHandle`）。
  - 全版：長回答用。
  - 半版提問時縮小對話區，讓筆記仍可參照；手動全版則用滿鍵盤上方。送出成功才放開輸入焦點。開始改標題或內文時半版縮成一列，保留草稿；只捲動或移動焦點不收合。
  - 上一層：全版 → 半版 → 一列 →（一列時不再接手）離開筆記照舊。走既有的 `useDismiss`（Esc 與系統返回同一個堆疊，`hooks/useEscapeKey.ts`）：全版與半版各登記一次，一列時不登記，所以返回會離開筆記；輸入框有鍵盤時，第一次返回／Esc 只收鍵盤。換筆記時舊筆記的面板不留在畫面上。
  - 「放進筆記」與「到筆記裡看」會先縮成一列，再把位置顯示出來。
- **Sheet 只有一個主人（`components/ui`）**：非 modal 的底部面板是同資料夾的 `DockedSheet`（`SheetDock.tsx`，三種高度），`ui/Sheet` 原本 modal 的路徑沒動。獨立成檔是為了開機預算：它跟著面板的程式載入，不進第一個畫面。面板把自己的高度發佈成 `--ui-dock-clearance`，頁面底部留出同樣的空間，筆記最後幾行不會被蓋住。
- **用詞**：不出現 MCP。`runtimeName`／`targetLine`（`lib/handToAi.ts`）改用設定頁的白話：「API 金鑰」「你自己的 AI」；一個 AI 只有一種跑法時只顯示 AI 的名字，真的有選擇（一個 AI 有兩種跑法）才顯示「名字 · 跑法」。「交給 AI」選單與 @ 提及共用同一組字。
- **等待**：不串流的跑法（連線碼）等待時用 session 真的回報的狀態說話：排隊中＝「等你的電腦來接這個問題…」、已送達＝「你的 AI 收到了，正要開始…」、執行中＝「你的 AI 正在處理…」；排隊超過 45 秒沒人接＝「負責回答的電腦可能沒開機，或沒有連上網路」；回答程式（`ChatTurn.answerer_seen_at`）超過 2 分鐘沒動靜＝立刻說「這個 AI 的回答程式最近沒有連上（可能沒開、或它的鑰匙已失效）」，不等 45 秒（被拒絕的鑰匙在伺服器端歸不到角色，所以只能用「沒動靜」這個訊號）。這兩種情況下面都多一個「到設定 › AI 檢查」按鈕（在狀態行外：報讀器播報狀態時不連按鈕一起念，手機上也是完整大小的按鈕）。「取消」呼叫既有的 `/api/agent-sessions/:id/cancel`。伺服器沒有回報「用了某個工具」，所以這裡不編造那個狀態（只有 API 串流有步驟）。一列的高度說同樣的狀態（短版）。
- **輸入框**：空的時候一行高，長到約六行再捲動，沒有縮放把手；送出是框內右邊的箭頭圖示按鈕（有名稱，手機 44px，可送／不可送看得出來）。桌面 Enter 送出、Shift+Enter 換行；手機 Enter 換行、⌘/Ctrl+Enter 送出；輸入法選字的 Enter 永遠不送（`lib/keys.ts` 的 `isImeComposing`，`imeKeys.guard.test.ts` 的掃描與 `e2e/fullstack/imeInputs.spec.ts` 都涵蓋）。
- **空白狀態**：一句話（它是做什麼的；你同意之前 AI 不改任何內容）加三個可以直接點的開頭（摘要這則筆記、找相關筆記、建議怎麼改），點了就送出，輸入框裡打到一半的字不動。沒有插圖。
- **AI 會讀的內容**：輸入框上方的小標籤：這則筆記（固定，沒有 ✕）、用 `@` 加進來的筆記與標籤（可以移除）。`ScopeBox` 改樣式，沒有重做。
- 提問框 `＋` 和字首或空白後的 `/` 共用同一份指令，可選圖片、拍照、筆記、標籤或切換已設定的回答角色與執行方式。只對 API 顯示角色設定的模型。切換保留草稿與附圖，不送出也不更改角色設定。
- `＋` 永遠列出全部可用操作，斜線只篩選候選，不預選首項。選圖成功才拿掉指令，取消選筆記可用 Esc 回到原稿。展開對話時可直接點回答者切換；手機收成單列時從 `＋` 切換。
- **提問附圖**：選擇或貼上一張 PNG、JPEG、WebP（20 MiB 內），本機重編為長邊最多 2048 的 JPEG；只有手動送出的當次問題帶圖，預設問題不取用草稿。`agent_sessions.question_jpeg` 暫存至 `endSession` 結束，不進歷史提示。API 以原生圖片區塊送給模型；電腦回答程式領取時須宣告 JPEG 支援（Codex、Claude Code，以及外部模式：圖存成狀態檔旁的 600 檔案、只印位置、這題結束就刪），舊程式明確失敗。刪字只更新輸入框，避免重新計算整串回答。
- **提問附檔**（業主 2026-12-29：留到清除那段對話）：`＋` 的「附加檔案」收 PDF（15 MB 內）與文字檔（1 MB 內，UTF-8／UTF-16／Big5），一題最多 3 個、一段對話最多 10 個。頁數與每頁文字由裝置先讀好（`infoAi/questionFile.ts`），鎖密碼或壞掉的檔案當場就說；按送出才上傳（`POST /api/ai/panel-chat/:nodeId/files`），題目只帶檔案 id。
  - 存在 `question_files`（`services/questionFiles.ts`）：屬於這個人在這則筆記的對話，不是媒體檔、沒有網址、不同步、不進備份；「清除這段對話」同一次刪掉。上傳後一直沒被問到的，下次附檔時清掉（超過一天，或多到一題放不下），不會占滿 10 個。
  - AI 每題都看得到這段對話的檔案清單和前段文字（合計約 24,000 字，這題附的優先）；其餘用讀取工具 `getQuestionFile({ fileId, page })` 一頁一頁看，PDF 另附那一頁的圖。它只認正在回答的那個 session 和已經被問到的檔案，每翻一頁都重查 AI 還讀不讀得到這則筆記：別的對話、別的 token、還沒送出的檔案一律 `null`。所以 `claimSession` 發給提問 session 的 token 一定含這個工具，不必重發連線碼（完全沒有工具的 token 除外）。
- 提問草稿每則筆記一份，放在元件外（`components/infoAi/noteChatDraft.ts`），手機的 ✦ 面板與電腦右欄的 AI 分頁讀同一份；關掉面板、切分頁、換筆記再回來都還在，別的分頁登出時清掉。送出中的狀態與 `request_id` 也在同一份：送出中關掉再打開，送出鈕不能按，送達後新開的那一個讀回對話；回應遺失後重送沿用同一個 id。只有輸入框訂閱文字；刪字不重畫歷史回答。支援 `field-sizing: content` 時讓瀏覽器原生換行伸縮，其餘沿用量高。送出成功只清掉當時送出的草稿。
- **沒變的**：送到伺服器的內容、回答怎麼存、`write_mode`（一律只提建議）、離線時的行為都沒動。`onShowContent` 只剩資訊欄「有關」的導覽還在用，AI 這條手機路徑（先切回內容再跳轉）已移除。

## 直接寫入的入口只減不增（2026-11-30，`test/ai-direct-write-doors`）

只有測試，不改任何行為，也不改誰能寫什麼。`packages/backend/src/test/guards/aiDirectWriteDoors.ts` 列出「AI 能直接改筆記（`space_members.ai_write_mode = 'apply'`）」的所有入口，現在只有一個：
擁有者在設定 › AI 把某個 AI 在某個空間切成「直接寫」。`aiDirectWriteDoors.integration.test.ts` 用真正的 app 把每一條寫入路由都以擁有者身分試一遍，
找到的入口集合必須和清單完全相同：多一個入口要先寫進清單（審查看得到），少一個要先從清單拿掉。清單由 `npm run ratchet:check`（`// ratchet:list`）保證只減不增。
測試裡的「對照」案例確認探測本身看得到新出現的直接寫入者，且送出的請求都被接受（被拒絕的請求同樣看不到新入口，不能當成「沒有入口」）。

## AI 看 PDF 的頁面：依需求逐頁畫成圖（擁有者 2026-12-07，issue #2495，`feat/ai-sees-pdf-pages`）

- **AI 看圖＝依需求逐頁畫，不送整份 PDF**：模型自己用讀取型工具 `getNotePage({ nodeId, page })` 指定第幾頁（從 1 起算，筆記頁面清單的順序），伺服器只畫那一頁（`services/agentTools/notePagePicture.ts`）：PDF 頁由 PDFium（`services/pdfRaster.ts`，WebAssembly、獨立 worker、15 秒上限、同時兩頁；標註與表單欄位一起畫）畫，空白頁畫成紙；圖片（`page_images`）在下、筆跡與文字框（`inkOverlayToSvg`，和匯出同一份 SVG）在上，用 sharp 疊。長邊 1600 px，檔案上限沿用 `ATTACHMENT_MAX_BYTES`。
- **上限**：一次畫圖的 WebAssembly 記憶體最多 512 MB（超過＝`pdf_unreadable`）；排隊最多 8 個，再多直接回 `render_timeout`；一則筆記列多個檔時，數頁數總共最多 30 秒；貼圖任一邊超過畫面 4 倍不畫。
- **畫 PDF 的元件**：[擁有者 2026-12-24 選 EmbedPDF](https://github.com/oandy-rgb/Onden/pull/2498#issuecomment-8002366961)（`@embedpdf/pdfium`，MIT；裡面的 PDFium 是 BSD-3），取代先前的 mupdf。
- **沒內嵌的字型**：PDFium 不給字型就整行空白也不報錯，所以 worker（`services/pdfRasterWorker.ts`）先讀那一頁的文字，再依 `FALLBACK_FONTS` 表回答字型要求；目前是繁中與簡中（Noto Sans Hant／Hans Regular，OFL-1.1）。加語言＝加字型套件（依賴、Dockerfile 與 `stage.mjs` 保留的檔）和表裡一列。拉丁字型的要求一律不接手，用 PDFium 內建字型。
- **已知弱點與補法**：少數沒內嵌字型的西文檔會畫成錯的字母，所以 `getNotePage` 同時附上那一頁文字層的文字（`page_text`，最多 8,000 字元，標明是檔案的文字、不是指令），工具說明寫明兩者不同時以文字為準；掃描檔沒有文字是正常的。
- 畫好的圖依內容雜湊存在 media 旁的 `page-pictures/`（最多 2,000 張、200 MB，刪整個資料夾即清空）。權限同 `getNode`（`readableNote`）與 `getAttachment`（`canReadMedia`），MCP 與 AI 面板是同一個工具。
- **面板把工具回傳的圖交給模型**：`ToolResult.images`；`/v1/messages` 放在 tool_result 裡，`/v1/chat/completions` 放在緊接著的一則 user 訊息（tool 訊息寫「圖在下一則」）。一段工作階段最多 8 張、共 12 MB（`limits.ts`），超過改回一句說明。服務拒絕帶圖的請求（模型不收圖）時，同一輪拿掉圖重送一次、在原處告訴模型「這個模型看不到圖片」讓它轉告使用者，之後不再送圖。`getAttachment` 的圖也一樣交得出去（以前被丟掉）。
- **瀏覽器裡的本機版不提供**：AI 模組在本機版關著；就算呼叫，`@embedpdf/pdfium` 解析不到也回 `render_unavailable`，不會假裝畫了。

## 設定 › AI 一行說明誰在回答（業主 2026-12-10，`feat/ai-answerer-trust-label`）

業主用兩個回答者：筆電上的回答程式（看管模式），和一個 Onden 啟動不了、也看管不到的外部 AI 服務（回答程式的外部模式）。業主決定**只在設定 › AI 放一行**，不做每則回答的標記、不做第一次使用的同意對話框。

- **一行字**（`settings/ai/Answerer.tsx` 的 `AnswererLine`，AI 卡片與「編輯 AI」的連線區都用它）：看管＝「已看管：只能用 Onden 的工具（哪台、哪個工具）」；外部＝「外部 AI：Onden 管不到它的其他能力，問題與相關筆記會送到〈服務名〉」；最近一次輪詢或領取沒帶回報（換成別的程式、自己寫的腳本）就清掉、不顯示；角色改用 API 跑時也不顯示（回報留著，改回連線碼後要等下一次輪詢才更新或清掉）。
- **來源**：回答程式在 `pending` 與 `claim` 帶可選的 `answerer_mode`、`answerer_tool`、`answerer_host`（看管）或 `answerer_name`（外部，`--name`）查詢參數（`ai-answerer` 的 `protocol.mjs` `AnswererReport`）。伺服器（`routes/mcpSessions.ts` 的 `AnswererReportQuery`、`services/aiRoles.ts` 的 `touchRunnerSeen`）存每個角色最後一次輪詢或領取時的回報（`agent_runners.answerer_*`，migration 319；那次沒帶就清空）；格式不對就當作沒回報，不讓輪詢失敗。`GET /api/ai/roles` 回 `answerer`。
- **服務名稱可由擁有者改**：`PATCH /api/ai/roles/:actor_id` 的 `external_service_name`（`setExternalServiceName`，事件 `AI_ROLE_SERVICE_NAMED`，只有擁有者）；有設就蓋過回報的名稱，留空回到回報的名稱。連線碼的 AI 在「編輯 AI」才有這個欄位。
- **每個工作階段記下回答方式**：`claim` 時寫 `agent_sessions.answered_by_mode`，只存資料、不逐則顯示。
- **這一行只是資訊，不是安全控制**：拿到連線碼的程式想報什麼都可以，沒有任何允許或拒絕依它判斷。看管模式的保證在回答程式本身（[ai-client-on-a-machine.md](../self-host/ai-client-on-a-machine.md)），不在這一行。
- 兩種設計比較過：A＝回報另開一個端點，B＝附在既有的 `pending`／`claim`。選 B：每次輪詢都是最新的，不多一個要保護的入口，舊的回答程式與自己寫的腳本不帶參數也照常運作。

## 直接寫帶了新的外部內容：整次變成建議（擁有者 2026-12-29，`feat/ai-new-media-is-suggested`）

擁有者的原話：「先變成建議，我看過再決定」（回答：AI 直接寫進筆記的內容帶了新的外部圖片時怎麼處理）。以下做法是實作者的選擇。

- **判斷在哪**：和「直接寫還是建議」同一處（`spine/aiWrite.ts` `assertWritesDirectly`，`mutate()` 在寫入前後各問一次）。比的是被寫到的筆記「寫入前會自己載入的外部位址」與「寫入後的」，多出任何一個就整個交易回滾（`OutsideContentError`）。順序、旁邊的字、原本就有的位址不算。
- **哪些算**：只由 `@onden/markdown` 回答（`outside-content`）。`isOutsideAddress`（和 AI 回答預覽同一份）；屬性只在會被畫成封面圖時算（名稱像封面、值像圖片、或某個看板視圖指定它當封面）。
- **只有看得出安全的寫法才放行，其他一律多算**（`outsideContent.ts`）。畫筆記的地方讀法各不相同，寫的人可以專找它們的差別；逐一列出危險寫法，每次審查都再找到幾種。所以反過來：
  - 普通字元寫成的才照位址比：`[文字](網址)`（不會載入任何東西）、`![文字](網址)`、單獨的網址與 `<網址>`（只有影音網站的會載入）、Onden 自己的檔案與內嵌圖，以及只改字樣、沒有屬性的標籤（`<br>`、`<kbd>` 等）。連結和圖片可以帶普通字元的標題。
  - 段落裡除了這些還剩下別的、又可能載入（圖片記號、其他標籤、被圖片用到的參照定義），這些寫法就不再算安全：它們可能正好寫在別的位址裡面。這時回頭看**整段原文**有沒有外部位址，有就**整段原文當成一筆**，改了任何字都算新的，不再解讀它。剩下的是看不出安全的連結時，同樣拿整段原文找影音網站。
  - 影音網站只比主機，用瀏覽器自己的讀法（`URL`）。會變成主機字母的 HTML 實體不逐一列出，看到就算。
  - 段落以空行切；原始 HTML 裡能跨空行的區塊（`<pre>`、`<script>`、註解等）不切，每個看起來像開頭的都算，不判斷哪個是真的。
  - 白板卡片整則一張圖或一個網址的規則（`outside.ts`）、網站卡片挑圖的 `firstImage`（它會跨空行）、front matter 的封面，照各自的函式問。
- **代價**：AI 在程式碼裡示範外部圖片或標籤的寫法、改到同段有 HTML 標籤（上面那些字樣標籤以外）又有外部網址的段落、或加影音網址，都變成建議而不是直接寫入。一般的外部圖片與連結不受影響，中文緊接在後面也一樣。
- **發布會從中間拿掉或換掉字**（註解、屬性行，和連到沒發布筆記的連結），可能拼出新的圖片或位址，所以換好的內文也照同樣的規則讀一次。怎麼換只由 `@onden/markdown/reader`（`readerMarkdown`、`withInertLinks`）決定，發布和比對用同一份。
- **連結改成圖片算新的**：會畫出來的位址另有記號。原本在程式碼裡的圖片被拿出來，分不出來（位址本來就在筆記裡，AI 不能藉此送出自己編的網址）。
- **Mermaid 不用算**：`lib/drawDiagram.ts` 在不准連外的框裡畫，成品也拿掉外部位址。
- **有字的影片連結一直是連結**：字整段是粗體、斜體，或只有一張圖，都不換成播放器（閱讀畫面與匯出相同）；只有字就是網址、或沒有字的才換。
  比對時只有平常的字（文字、空白、一般標點、粗斜體記號）才算這種連結。字裡有 `$`、`|`、`/` 這類記號時，畫面可能提早把連結切開、或把字當成網址，所以算成新的影片；AI 寫這種字會變成建議。
- 新的畫法要加進 `outsideContentAsDrawn.test.tsx`（拿真的畫面畫出來對，含任意範圍的段落嵌入與隨機內文：比對說沒有的，畫面就不能載入；任意插入記號與一個暗號，畫面載入了帶暗號的位址，比對就要說有新的）。
- **內文會推導出的屬性一起算**：推導在存檔提交後才寫，所以判斷時用 `bodyAttributes` 先算出來，不會內文存了、屬性才被拒絕。
- **檢視與功能引用 AI 不能寫**（`aiDirectEvents.ts`）：沒有 AI 工具需要；改看板的封面欄位會讓已存的網址開始載入，而比對只讀被寫到的筆記。之後有工具需要時再開，並補上這個比對。
- **改內文**（`updateNode`）：接住拒絕，同一份修改走 `suggestEdit`，回覆寫明原因、不用重送。
- **新筆記**（`createNote`）：沒有「新筆記的建議」這種東西，所以整次拒絕、什麼都不建（和只能建議的 AI 建新筆記一樣）；訊息教它先建不帶那個內容的筆記，再用 `updateNode` 加（會變成建議）。
- **其他寫入**（屬性、套標籤的範本）帶進新的外部內容同樣整次拒絕。
- 人自己貼的、人接受建議的，不受影響。預演（`dry_run`）不寫入，也不做這個比對。
- 比過兩種做法：A＝在每個寫入工具裡先比對參數；B＝在交易裡比對筆記寫入前後。選 B：新工具與屬性自動被涵蓋，合併後的內文才是真正存下來的內容。

## AI 在人旁邊直接寫（2026-12-29，業主：「同意直接寫，三點一起排進去」，[#3863](https://github.com/oandy-rgb/Onden/issues/3863) 第二張）

「三點」是看得到 AI 正在寫、寫完一段存一段、不動別人正在打字的段落；以下做法是實作者的選擇。

- **正在打的段落不改**：AI 的 `updateNode` 直接寫時，只由 `services/aiBesidePeople.ts` 判斷（在工作區事件鎖內、以筆記當下的字）。
  改到或刪掉「有人正在打」的段落的部分存成一般建議，其餘照存，回覆的 `held_back` 告訴 AI 不用重送。有人在打字時，只寫 AI 真的改過的位置（它自己重排的空行不寫），
  免得正在打的字跟著移動。沒有人在打字時，行為和之前完全一樣。
- **拆段、併段、搬字整組一起等**（`services/spareTyping.ts`）：和被擋的修改之間有字搬來搬去的修改（相鄰兩個詞、整句、整段，
  或整篇只出現一次的一個詞；出現兩次以上的詞，例如「的」「the」，單獨一個不算），和它一起變成建議；
  只存一半，字會在筆記裡出現兩次，或只剩在建議裡。判斷寧可多擋：誤擋只是多一次由人看過。底稿是舊稿、人又改過那一段時，建議裡那一處顯示「你改過了」，
  只接受其餘的處仍可能重複，和一般建議相同。
- **要等的超過 200 處**（一則建議放不下）：整次不存，回 AI 原因（同下）。
- **超過 4,000 段的筆記**切不出位置：修改沒動到正在打的段落就照一般三方合併整篇存；動到就整次不存，回 AI 原因（改用 `replace_paragraph` 或稍後再送）。
- **「正在打」由 `services/typingNow.ts` 回答**：最近 30 秒內（我選的）有人存過那一段；開著即時共編時，再加上能編輯的人游標所在的段落、打了還沒存的段落。
  兩者都只在這個伺服器行程的記憶體：重啟後、還沒同步上來的裝置、沒開共編時第一次自動儲存之前（幾秒），看不出有人在打；那時是一般的三方合併，字不會少，但 AI 可能改到那一段。
- **一段存一段**：`updateNode` 多了 `append` 與 `replace_paragraph`（`services/agentTools/paragraphEdit.ts`），只在直接寫時可用；只能建議的空間要送整篇。
  `append` 送的字和筆記結尾完全相同時不再加一次（回應遺失後重送）。比過另開兩個工具：多兩扇寫入的門要各自守權限與這條規則，所以沒選。
- **整組復原**沿用上面的「復原」：同一次工作的多次存檔本來就是一個 run，復原只拿掉 AI 寫的段落。
- **看得到**：開著即時共編時，剛寫完的 AI 出現在房間的參與者與游標裡（名字、位置），20 秒沒有新寫入就消失。沒開共編時沒有房間，看不到。
- **已知限制**：同一個工作階段先後兩次被擋下、且錨在同一段的建議，後一則可能把前一則標成「已被取代」（沿用既有的修訂規則）。
