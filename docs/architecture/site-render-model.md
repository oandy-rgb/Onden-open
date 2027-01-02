# 網站的呈現模型（W38）

> 狀態：現行
> 涵蓋：packages/backend/src/modules/website/publishing/servedSite.ts, packages/backend/src/modules/website/publishing/publishedSet.ts, packages/backend/src/modules/website/publishing/takenDown.ts, packages/backend/src/modules/website/publishing/snapshot.ts, packages/backend/src/modules/website/publishing/preview.ts, packages/backend/src/modules/website/publishing/siteDiff.ts, packages/backend/src/modules/website/publishing/handwritingPages.ts, packages/backend/src/modules/website/publishing/drawingEmbeds.ts, packages/backend/src/modules/website/publishing/pagesPush.ts, packages/backend/src/services/siteDefault.ts, packages/frontend/src/components/siteFrame/**

何時讀：改發布、網站上有哪些筆記、下架、發布前預覽、網站的 Markdown 輸出或手寫頁時。
W38 開工前的「現況」（兩套渲染器、快照與即時資料混用）、選項比較與實作順序已移到 [site-render-model-history.md](site-render-model-history.md)。
發布改版的整體設計見 [發布改版](proposals/publish-redesign-2026-10-24.md)（分享連結、學員 token、集合、`pageLayouts`、`site.json`、`dist-published` 都已刪除）；
版面是「盒子與零件」，見 [網站的盒子模型](proposals/site-boxes-2026-11-01.md)；舊網址轉址見 [舊網址轉址](proposals/site-stable-urls-2026-11-04.md)；
流程圖與狀態圖在發布時排好版，見 [發布時預先排好的圖表](precompiled-diagrams.md)。

## 呈現模型：快照為準，下架即時（使用者 2026-10-14 決定，選項 B）

- 網站的內容與設定是最近一次發布的快照（`publish_snapshots` 一列，`publishing/snapshot.ts buildAndEnqueueSnapshot`）：筆記的 Markdown 原文（id、標題、slug、正文、父層、標籤）、edges、首頁，
  先做 redaction（未發布的 wikilink 變成網站語言的佔位字：中文網站「（未公開）」、英文 "(private)"，`siteWords` 的 `privateText`；未發布的父層拿掉）。快照另帶 `redirects`。
  筆記嵌入的手寫圖跟著筆記凍結進快照（見〈嵌入的圖跟著筆記走〉）。
- **藏起來的字不公開**：HTML 註解與單獨一行的 `key:: value`（`@onden/markdown/reader` 的 `readerMarkdown`，照解析器讀的判斷，程式碼與公式裡的字保留）。發布凍結時先拿掉；服務時與儲存版本清理經 `redactPayloadNodes` 再過一次（舊快照不必重新發布，段落位置跟著移），單篇匯出也一樣；存著的筆記不改。
- 筆記上站的文字不含最前面的屬性區塊，只留網站自己會讀的 `description`，以及值裡真的有圖片語法（`firstImage` 找得到）的 `cover`；其他 `cover` 值網站不畫，也不送（`@onden/markdown` 的 `readerView`，和隱藏註解同一條規則：先拿掉註解，再整理屬性區塊，最後拿掉 `key:: value` 行）。此規則之前存的快照在送出時套同一條，不用重新發布。要公開的其他欄位走檢視裡選的欄位。
- 即時資料只能**撤下**，不能新增或修改內容：服務出去的是「最近快照 − 下架」（`servedSite.ts loadServedSite`；下架判斷見下面的「拿下來的內容不會自己回來」）。
- 反向連結與關係圖共用同一份公開文章索引。`articleLinks` 先依序收錄快照的連結，再用 `scanWikilinks`（原始文字的每個 `[[…]]`，連程式碼區塊裡的也算，與 app 的反向連結及後端存的連結同一個定義）與 `servedLinkTarget` 補入公開內文裡漏記的連結。這是線性字串掃描、不解析 Markdown，換版本不必重解析整站。來源和目的地都要在扣掉下架後的快照裡，排除自我連結，同一方向只列一次。文章陣列或連結陣列換了就重建索引，不回寫發布資料。`backlinksOf` 另替來源補上原句。
- 現行文章末尾的「文章關係」用原生 `details` 分列連到本文和本文連出的筆記，只列一層。沒有直接連結或正在讀舊版文章時省略此區。頁首和「文章關係」都能開啟「全站關係圖」`/site/links/graph/`，每篇公開筆記列出自己的去向，沒有連結的筆記仍可點開。導覽使用靜態 HTML 連結，不需 JavaScript。頁首、網站地圖和靜態輸出共用 `graphPath`。舊版自由首頁的頁首照原樣不列此頁。
- 「最近更新」在 `/site/updates/recent/`，路徑保留單段網址給同名文章。一般頁首導覽、sitemap 和靜態輸出共用 `recentPath`。清單沿用首頁的 `articlesOf`、`byUpdated` 與 `NoteRows`，列出扣掉下架後的公開文章，首頁和標籤筆記不列入。日期依發布時的內容更新日，整站再次發布不會讓所有文章跳到最前面。
- 文章的「最近發布紀錄」保留連續在站期間最多二十次網站發布（含本次）。`carryReleaseIds(workspaceId, nodes)` 只延續快照識別，排除已下架文章。現行頁一次批次讀取發布時間，不讀舊正文。歷史頁用 `loadServedSite(workspaceId, edition)` 讀指定版本，取連續公開的文章，再共用下架過濾、凍結查詢與文章呈現；媒體須仍可匿名讀取。下載版把歷史頁另存成 HTML。沒有識別的舊格式從最近一次起算，重新上架從新發布起算。
- 靜態輸出由 `sitePagePaths` 把同一個版本的舊文章排在一起。伺服器端的 `loadEdition` 只留上一個讀過的歷史版本，現行站另外保留。每次讀頁都向後端確認，只有同一版回 304 才沿用資料，200 重新讀取，錯誤不使用舊副本。這減少傳輸和解析，後端仍逐頁計算下架後的資料與 ETag。
- 發布與刪版共用工作區事件鎖。發布在鎖內確認目前擁有者、核對預覽、延續歷史並排入靜態輸出。相同請求鍵只提交一次，回滾時請求鍵、版本、事件和排程一起撤銷。發布時間取鎖內實際寫入時間，至少比上版晚一微秒，避免同一交易的發布並列。
- `removeEdition(actor, workspaceId, snapshotId)` 只允許業主刪除一次舊的整站發布，不能刪現行版。若選到現行版（409 `current_snapshot`），提示先發布新版。若版本已不存在（404 `snapshot_missing`），提示這次沒有刪除任何版本，從發布紀錄移除該筆並重讀清單，不重送刪除。重讀失敗時仍保留現行版與其他版本。兩種拒絕都由共用寫入流程提示一次。刪除與靜態輸出排程一起提交；不影響筆記編輯歷史，無法收回讀者已下載的檔案。
- **整站下架**：`takeSiteDown(actor, workspaceId)`（`POST /api/site/take-down`，只有業主；不受網站功能開關限制），關閉「網站」功能時詢問。最新快照的每則筆記記進 `taken_down`，另記 `site_down`：所有讀者出口（`/api/site` 與舊版本、搜尋、下載、靜態主機、附件）和從未發布一樣，靜態主機收到空的網站。不刪任何版本；下次發布照常上架，舊版本的鏈從那次重新算。
  快照之後新發布的筆記、改過的正文與設定，等下一次發布才生效；沒有快照時網站是空的。
- 同一份「快照 − 下架」是所有出口的來源：自架的 `/site/...`（`packages/frontend/src/pages/site/`，Astro SSR，讀 `GET /api/site`）、zip 匯出（`GET /api/export-static`）、外部靜態主機（`pagesPush.ts`，用 `loadServedSite`）、
  單篇匯出（`singleNoteHtml.ts`）。zip 與靜態主機存的是同一份已渲染的 HTML（`siteBundle.ts`）。
- 媒體由 `canReadMedia`（`services/mediaAccess.ts`）檢查。上傳檔案由第一篇認領它的筆記決定讀者能否開啟。把網址貼到別篇不會轉移擁有權。現行頁和歷史頁都在 `applyTakedown` 送出前移除匿名讀者不能讀的媒體網址。最新快照中由仍在站的擁有筆記攜帶的上傳檔，用 `snapshot_media` 和 `media_uploads` 一次核對。其餘交給 `siteShowsMedia` 判斷，含網站設定和匯入檔案。網站、RSS 和靜態輸出共用過濾結果。`bundleSiteFiles` 按檔名去重，複製前再次確認可匿名讀取。

## 網站上有哪些筆記（業主 2026-11-10，2026-11-13、2026-11-14 補充）

2026-11-10：網站上有哪些筆記改成**以空間決定**（業主，參考 Obsidian Publish 的包含資料夾、Notion 的頁面樹、Logseq 的全部公開）：空間打開「發布到網站」，裡面的筆記都在網站上，除非被排除——筆記自己的「不發布」（`_published` = `false`，優先於空間）、空白筆記（沒有文字、底下沒有筆記、旁邊沒存東西）、從訂閱存下的文章（`source_type = rss`）。「發布」（`true`）讓空白筆記或存下的文章照樣上去；在不發布的空間裡沒有作用。唯一條件在 `publishing/publishedSet.ts publishedNodeIds`。首頁沒指定時，用網站頁數最多的那個空間的最上層筆記（`siteHome.ts`）。新工作區的預設空間發布開關是關的；migration 186 把從沒發布過東西的空間關掉。下文寫的「`_published` 的筆記」都改讀成「網站上的筆記」。

2026-11-13（業主）：**在「不發布」的筆記底下新建的筆記，預設也「不發布」。** 只看**直接上層**自己的 `_published`：上層是 `false`，新筆記就帶 `false`；上層的上層不發布、但上層已被「放回網站」，照一般筆記算。決定只在「新建」那一刻（`noteCreate.ts createNote`，另有複製與範本子項兩個不經 `createNote` 的 INSERT，都呼叫 `services/siteDefault.ts`），前後端共用 `@onden/markdown` 的 `newNoteSiteDefault`，離線建立時前端先畫出同樣的結果。**不改既有筆記**（沒有 migration，不補標記）；**搬動筆記不套用這條**（跟不跟著變待業主決定）。怎麼分辨「自己標的」與「繼承預設的」：繼承時除了 `_published`＝`false`，再寫一個系統屬性 `_published_by_parent`＝`true`；之後任何對 `_published` 的寫入（不發布、發布、放回網站＝移除）都會移除它，所以帶著它的「不發布」一定是預設來的。發布前預覽的 `left_out` 多一個原因 `kept_off_by_parent`（舊版前端不認得時，與 `kept_off` 一樣當成「不發布」顯示）；筆記的網站列與預覽對話框用白話說明原因，旁邊有「放回網站」。

2026-11-14（業主，「按建議」）三條發布規則：

1. **拿下來的內容不會自己回來。** 筆記離開網站（不發布、刪除、所在空間的發布關掉），之後又符合條件（「放回網站」、還原、重新打開空間開關），**不會**立刻用舊快照的文字重新上線，要等業主下一次按發布。做法：服務出去的是「最近快照 − 下架」，所以在**會讓東西下架的同一個交易**裡（網站模組的 hook 本來就在那裡要求重建，`requestSiteRebuild`）先把「快照裡有、現在已不在發布集合」的筆記 id 記進**那份快照自己的 payload**（`taken_down`，`publishing/takenDown.ts recordTakedowns`）。讀者面的所有出口（`loadServedSite`、媒體閘門 `servedSiteShowsMedia`、筆記的網站狀態 `noteSiteState`）用 `servedNodeIds` ＝ 發布集合 − `taken_down`；新快照與預覽仍用 `publishedNodeIds`，所以下一次發布會把它們（以現在的文字）帶回來，記錄隨舊快照作廢，不需要清除、也**沒有 migration**。發布前預覽的 `diff.returning` 列出這些筆記（不再重複列在 `changed`）；前端在「放回網站」與空間開關旁說明「下次發布時才會回到網站上」。筆記被清空（2026-11-20 業主「按建議」）：清空正文會讓筆記因空白規則離開發布集合，所以和其他下架一樣：網站模組的 `contentCommitted` hook（`takenDown.ts emptiedOnSite`：正文空白、且最新快照還帶著它、且還沒記為下架）在同一交易要求重建，`requestSiteRebuild` 一併把它記進 `taken_down`，靜態副本不會留著舊頁。清空後再寫字，它仍等下一次發布才回來。下架紀錄與重建要求寫不進資料庫時，讓東西下架的那次操作整個回滾、回失敗（業主 2026-12-31；分類見 `modules/website/index.ts`），不會回成功卻讓網站留著舊內容。
2. **「不發布這則」遇到底下還有網站上的筆記時問一次**：「底下 N 則要不要一起不發布？」（一起不發布／只有這則）。「一起」走 `POST /api/publish/keep-off-subtree`（`services/siteDefault.ts keepSubtreeOffSite`）：同一個交易裡，根的 `ATTRIBUTE_SET` 是原因，每則底下的 live 筆記各自的 `ATTRIBUTE_SET` 都 `triggered_by` 它，各自用自己的 `set_attribute` 權限判斷（任何一則不行就全部不寫），所以一次 `restoreEvent(根事件, { cascade: true })` 就是一次復原。「只有這則」維持原行為：底下的筆記仍在網站上，`scrubUnpublishedParents` 把它們的上層拿掉（不洩漏不發布的上層）；該筆記的網站列顯示「底下 N 則仍在網站上」。**搬動**筆記到「不發布」的筆記底下：目前沒有相關對話框，維持原樣（搬動不套用此規則）。
3. **網站是工作區擁有者的。** 非擁有者不能把自己的個人空間打開「發布到網站」（`services/spaces.ts updateSpace` 回 403 `owner_only`；設定 › 空間與成員不顯示該開關）；`spine/spaceScope.ts publishableSpaceNodeIds`（發布集合的共同底線）也**永遠不含**非擁有者個人空間的筆記，即使開關早已是開的，所以不需要 migration。擁有者自己的個人空間照舊可以。


2026-11-16（#1668，網站發布掃描 13）幾條細節：

- **「一起發布」只標得上站的筆記。** `POST /api/publish/include` 先問 `publishing/publishedSet.ts blockedFromSite`（`PAGE_SQL` 與 `publiclyReadableNodeIds`，即 `publishedNodeIds` 自己的條件）：`hidden`、`space_not_published`、`not_a_page`（垃圾桶、標籤定義、系統機器；操作者讀不到的筆記一律是這個，不洩漏原因）回在 `failed`，不寫 `_published`。前端 `reportIncluded` 依原因各說一句。
- **靜態副本的位址跟著現在的設定。** `publishing/cname.ts staticSiteUrl`：設了自訂網域就是 `https://<網域>/`，否則 github.io，沒有外部主機就是 `null`。靜態副本的 canonical／sitemap／feed／robots、發布紀錄的「檢視網站」連結（`listSnapshots` 與 `loadServedSite` 的 `artifact_ref`）都在**讀取時**算，不用發布當下存下的值（欄位仍照寫，沒人當依據）。設定改了 `custom_domain`（設、改、清掉）時，`spine/nodeHooks.ts siteConfigCommitted` 讓網站模組排一次重推（`requestSiteRebuild`），CNAME 與連結同時換。
- **查單篇網址不載入整站。** `servedSite.publishedUrlFor` 用 `publishing/latestSnapshot.ts storedNote` 取那一篇，並與 `loadServedSite` 一樣認 migration 201 之前以舊 id 存的快照（`withFormerIds`）；`noteSiteState` 用同一個 `storedNote`。讀快照裡筆記的查詢只准寫在 `latestSnapshot.ts` 與列在 `publishSnapshotReads.guard.test.ts` 的整站讀取者。已知還沒收斂：`noteSiteState` 的 `candidateNote` 仍對全部已發布筆記做 slug／alias／標籤整理。

## 一套 Markdown 管線

網站、匯出與 App 用同一份管線 `ondenMarkdown(profile)`（`@onden/markdown`，說明見其 README），只有兩種 profile：`app`（編輯器、卡片、複習、RSS 閱讀器）與 `published`（網站、匯出）。
後端 `publishing/htmlUtils.ts md2html` 是 `published` profile 的靜態 HTML 輸出；前端 `components/MarkdownRenderer.tsx` 用同一份管線，由 `profile` 選擇。

- **`published` 不吃內嵌 HTML**：筆記裡的 HTML 顯示成文字；匯出跟著網站走，因為匯出就是網站的離線版本。放行的是 Onden 編輯器自己會寫出的標籤（底線 `<u>`、螢光筆 `<mark>`、`<audio>`、`<video>`、`<source>`，
  以及圖說用的 `<figure>`／`<figcaption>`、白名單主機的嵌入 `<iframe>`），屬性仍經 sanitize 過濾（例如 `onerror`、`style` 會被拿掉）。sanitize schema 只有一份（`markdown/src/sanitizeSchema.ts`），快照測試把關。
- **mermaid 不打包進匯出**：網站載入後再畫；zip 與單篇 HTML 輸出 `<pre class="mermaid">`，離線開啟時顯示原始碼。流程圖與狀態圖例外，見 [發布時預先排好的圖表](precompiled-diagrams.md)。
- 網站有 callouts。數學由 remark-math + KaTeX 渲染。筆記預覽與網站文章共用 MarkdownRenderer.css，獨立公式超過欄寬時可在公式內左右捲動。`math` 選項只在 RSS 閱讀器關掉（外部文章裡的 `$5 to $10` 是價格）。
- class 只允許管線自己用的（callout、math、程式語言、`md-`），避免筆記或 RSS 文章借用 App 的 CSS 偽裝畫面。

## 發布前預覽：預覽就是候選快照

- `POST /api/publish/preview`（唯讀，與發布同一個權限）用和 `buildAndEnqueueSnapshot` 同一個建構函式（`buildCandidate`）產生候選快照，不寫入、不排推送，回傳：
  與**上次發布的快照**的差異（新增、移除、內容有改、順序有動、連結有變、設定有變）、會變成佔位字的連結（`private_links`，`shown_as` 是讀者看到的字）、
  會跟著筆記一起公開的圖（`embedded_pictures`，每張一次，帶顯示它的筆記與手寫的 id）、不會公開或不會打包的圖片、候選內容的 hash，以及 `left_out`。
  差異是跟上次快照比，不是跟讀者現在看到的比：下架立即生效，讀者看到的永遠是候選的子集，拿來比的話「移除」永遠是空的；已經下架、這次才正式移除的筆記標成「讀者已經看不到」（`taken_down`）。
- `left_out`：不會上線、但業主可能想知道的筆記與原因：標了「發布」卻被擋（`hidden`＝隱藏；`space_not_published`＝所在空間未開發布，附空間種類與名稱），以及發布中的空間裡被排除的
  （`kept_off`＝自己設成不發布；`kept_off_by_parent`＝建立時上層不發布而預設不發布；`blank`＝空白；`saved_article`＝從訂閱存下的文章）。與 `publishedNodeIds` 同一條件，只列操作者讀得到的筆記，不洩漏他人私人空間的標題。
  `POST /api/publish` 的回應也帶同一份，所以「發布成功但網站是空的」一定有說明。對話框據此給動作：搬到可發布的空間（先顯示搬過去誰會多看到，確認後才搬）或開啟該空間的發布設定；不改新筆記預設在「只有我」。
- **`preview_hash` 必填**：`POST /api/publish` 不帶 hash 回 400，不發布；帶了但伺服器重建的候選內容 hash 不同，回 409 `preview_stale`（「內容在預覽後變了，請重新預覽」）。使用者確認的就是實際發布的。
  不新增內容的內部重建（`republishSite`，取消發布後的重新部署）不經過這條路，只用已經發出去的快照重做輸出。介面上的發布路徑都先預覽再帶 hash（`usePublishReview`）。
- **對話框**（`PublishPreviewDialog`）：第一句是整次發布的摘要（「新增 3 篇 · 更新 5 篇 · 撤下 1 篇」）。**這次才要公開的筆記（新上線、回到網站）一律直接列出，不收合**；
  要業主決定的（首頁引用了未發布的筆記、標了「發布」卻沒上）也直接顯示。其餘各收成一行加數量，點開才看清單；
  「會一起公開的圖」只要有一張來自網站上沒有頁面的手寫，就預設展開，之後重新預覽也不自己收起來；「連到私人筆記的連結」一律預設展開，因為連結的文字會公開。筆記都沒變、但下面還有要看的項目時，第一行說「筆記沒有變動，再發布一次網站維持原樣，並套用下面幾點」，不再只寫「沒有變動」；
  「會一起公開的圖（N）」列出 `embedded_pictures` 的縮圖與所在筆記，每張有「不公開」（對那張手寫設「不發布」，提示裡可以復原，之後重新預覽）；
  確認、取消那一列固定在對話框底部，內容自己捲動；按「確認並發布」後由提示說「已發布 · 時間」並附「開啟網站」（`usePublishReview` 經 `publishedAnswer`），失敗則保留整份預覽、按鈕改成再試一次。
- **同樣內容一定得到同樣的 hash**：候選內容的每個查詢都有完整排序（`created_at` 相同時以 id 決定，標籤列也排序）。
- **差異與 hash 用同一份「讀者看得到的內容」**（`publishing/siteDiff.ts`）：每則筆記的標題、網址、內文、上層、標籤、它在兄弟筆記間的順序（`moved`），以及它兩端的已發布連結（`links_changed`，Related／反向連結／導覽連結），加上網站設定。
  hash 只算這些，所以預覽說「沒有變動」時發布不會 409，409 時新預覽一定列得出變了什麼。`updated_at`、原始 `sort_order` 數值、`node_type`、`side_effects` 不算；
  快照仍存確認當下的 `updated_at`，網站上的日期、sitemap 的 lastmod 和 feed 的 pubDate 都讀它。設定的差異用 canonical JSON 比對，因為 jsonb 會重排 key。

## 讀者功能：連結預覽、連到這裡的那一句、閱讀時間、分享圖（feat/site-reading）

都在同一份 SSR 頁面裡完成，不打 API，所以 zip 與 GitHub Pages 副本一樣能用。

- **連結預覽**（設計的 `reading.preview`）：文章頁帶一段 `<script type="application/json" id="s-previews">`，
  只放「這一頁連到的、且在網站上的筆記」（內文連結 + 連到這裡的來源，最多 50 篇），以筆記 id 為鍵；
  內文與「連到這裡」的連結帶 `data-note`，`SitePreview.astro` 的小腳本據此取卡片。
  文字（更新日、閱讀時間）在伺服器端就依網站語言組好，腳本沒有自己的字串。
  滑鼠停在連結上或以鍵盤聚焦才顯示卡片，Esc 可關閉。內文連結和反向連結都保留瀏覽器的原生導覽，觸控點一次或按 Enter 就前往文章。
  卡片的「打開這篇」用觸發連結自己的 `href`，副本裡是相對路徑，不必在 JSON 裡改寫。
- **連到這裡的那一句**：`backlinksOf` 回傳 `{ node, places }`；句子由 `@onden/markdown` 的 `linkPlaces`
  從來源筆記的 Markdown 取出（段落或清單項、去語法、連結字標 `<mark>`、約 80 字）。
  `![[…]]` 內嵌在發布時已變成 `[[…]]` 連結，所以伺服器端的 `serveDrawingEmbeds` 把「變成連結的內嵌」本文留在
  節點的 `embeds`，頁面才分得出「內嵌了這篇的一段」與一般連結。
- **空間文章內文**沿用 `MarkdownRenderer` 的唯讀核取框。無序清單只在有核取框的項目移除圓點。每一行都為核取框和筆記預覽的間距預留空間，長任務的續行和首行文字對齊。見 `siteTaskIndent.spec.ts`。發布時在 Markdown 表格外加一層，空間文章用它捲動寬表，表格本身保留原生欄寬分配。程式碼字級由 `pre` 決定，語法上色區塊沿用已有的捲動、內距與配色，停用腳本時隱藏複製按鈕。測試見 `sitePages.spec.ts` 的 App 預覽、公開頁及 ZIP 比對。
- **空間文章的行內標記**取自空間版面的深淺調色盤。重點以 16% 警示色混合紙色，刪除線用次要文字色。行內程式碼沿用筆記預覽的 0.85em 字級和一像素細框。程式碼區塊維持原樣。作者自訂標記顏色仍可優先套用。見 [行內標記驗收](../../packages/frontend/e2e/fullstack/siteInlineParity.spec.ts)。
- **語法上色**共用 App 的 `syntax-highlight.css`。網站和工作室預覽以 `light-dark()` 讀取現有 `color-scheme`，同時選取程式碼的底色、文字和語法顏色。固定配色依作者設定，跟隨系統時允許讀者手動切換。公開頁與 ZIP 不需額外腳本。不支援 `light-dark()` 的瀏覽器保留原有的明確深色選擇，停用腳本時無法自動切換語法顏色。
- **閱讀時間**（筆記頁的 `note.meta` 盒子可顯示）：`readingMinutes`，中日韓字 ÷ 400 + 其他字詞 ÷ 200，至少 1，程式碼區塊不算。
- **分享圖**：文章第一張圖（`coverImage`）→ `og:image`（絕對網址）＋ `summary_large_image`；沒有就用網站標誌；
  再沒有就維持小卡片。靜態副本換主機時，`retargetStaticSite` 把 `og:image` 換成新網址的 `media/…`。
  **沒有做「自動產生 1200×630 的圖」**：repo 沒有 CJK 字型檔（只有 Fraunces／Plex），要產生中文標題必須新增
  數 MB 的 Noto Sans TC 與 resvg，並在發布時為每篇產圖、再讓副本爬進去，超出本批範圍。
- **不洩漏**：頁面只由「已在網站上的節點與邊」組成（`servedSite.applyTakedown`）；預覽資料、連到這裡、head 都從同一份節點算，
  沒有另一條取得筆記的路。測試：`siteReading.test.tsx`。

截圖（本機 SSR + 假 API，Chromium 桌面與手機尺寸，非真機）：
（截圖未隨公開庫附上：桌面懸停卡片）、
（截圖未隨公開庫附上：連到這裡的那一句）。

## 手寫筆記自己的那一頁（feat/site-handwriting-page）

已發布的手寫筆記在自己的頁面上畫出手寫。哪些筆記、哪些頁算數只由 `@onden/markdown` 的 `noteHandwriting` 回答（舊形狀的 `ink_data`，或一打開就是手寫的筆記頁面清單裡的空白頁；打字筆記旁另加的「手寫」分頁與 PDF 筆記不算，引用它們的一塊也不畫；見 [ink-attributes.md](ink-attributes.md)）。做法跟 `![[手寫]]` 嵌入走同一條路，一樣是「發布時凍結、提供時再變成內文」：

- **發布**（`publishing/handwritingPages.ts prepareHandwritingPages`，由 `buildCandidate` 呼叫，只讀已發布集合）：節點上只記 `ink_pages`（每頁一個 `/api/media/ink-<雜湊>.svg`）。**這一步不畫圖**：一萬筆的手寫約 2 秒、17 MB，而 `buildCandidate` 每次預覽、發布、分享選單狀態都會跑。檔名由「畫法版本號（`INK_PAGE_RENDER_VERSION`）＋工作區＋筆記＋手寫值的雜湊＋頁的 key」而來，所以不用畫就知道名字，同一份手寫重複發布也是同一個檔；候選快照只帶每個檔的 `render`（`Candidate.handwritingPages`），圖不進快照。
- **放上去的貼紙**（`page_stickers`，`@onden/markdown` 的 `placedSticker`）：畫在它所在的那一頁上（疊在圖片之上），存著的手寫頁檔檔名算進它；嵌入的手寫圖與引用區域同樣畫。存著的檔不含貼紙裡圖片的位元組，只寫檔名（`pendingPictureHref`），**每次送出時**才放進去（`stickerPictures.composeStickerPictures`／`servedSite.applyTakedown`）：判斷和正文圖片是同一個（公開站 `servedSiteShowsMedia`，擁有那個檔的筆記在這次發布裡而且帶著它；登入下載 `canReadMedia`），通不過就是灰框，筆跡照畫。所以圖的主人取消發布、丟垃圾桶或搬進私人空間後，不必重新發布就拿不到；手寫頁上的貼紙圖片也算那篇筆記帶著的圖（payload 的 `sticker_media`，不送出）。這些回應的 ETag 依組好的內容算。靜態匯出在產生當下組好。頁上的一般圖片照舊不畫。
- **存檔**（`storeHandwritingPages` → `services/media.ts storeGeneratedMedia`）：檔案不存在才畫，畫完原子寫入並記成那篇筆記的媒體。預覽（交易外）、發布路由與核准後的發布（`warmHandwritingPages`，交易外）都會先存好，所以發布交易裡通常只剩寫一列資料。改畫法就要升 `INK_PAGE_RENDER_VERSION`（`handwritingPage.test.ts` 釘住一張固定圖的雜湊，沒升會失敗）。
- **回收**：發布記好新快照後，`forgetReplacedPages` 把這個工作區中新快照沒有用到的 `ink-*.svg`（改過手寫留下的舊檔、預覽產生但沒發布的檔）忘掉，走 `services/media.ts removeMediaFiles`（與永久刪除共用同一個刪法：交易裡把附件紀錄換成移除記號、誰都讀不到，提交後刪檔，刪掉才移除記號；刪不掉的啟動時與每小時再試）；永久刪除筆記時 `purgedContent` 也把這篇擁有的檔案列入，一起收掉；別處（例如別則筆記貼了網址）還指到的手寫頁檔不轉給任何筆記：它的 `generated_media` 列留著、不再指向筆記，只有當初發布的人讀得到，網站也不再顯示（`anonymousMediaOwners` 對這種檔回空）；之後任何筆記（別的空間的、同空間新建的、上傳者自己的）再存檔、內文帶著它的網址，都認領不到它（`claimUploadedMedia` 跳過已釋出的檔與 `ink-` 開頭的產生檔）；下次發布時沒被新快照用到就照上面一起收掉。
- **提供**（`serveHandwritingPages`，在下架過濾之後、與預覽）：`ink_pages` 變成內文後面的 `![][ink-page-N]`，其位址 `/api/media/….svg#ink-page-N` 帶穩定記號（`@onden/markdown` 的 `handwritingPageMarkdown`／`handwritingPageNumber`），之後就是一般 Markdown 圖片，網站、RSS、分享連結、zip、靜態主機都不必認識手寫。alt 不寫在伺服器：它依網站語言，由網站的 renderer 產生（`siteLocale` 的 `handwritingPage`）。預覽與發布後一樣用網址讀圖（預覽的圖只有能讀那篇筆記的人打得開），回應不再內嵌每頁約 22 MB 的 base64。
- **下架即時**：圖是媒體檔，能不能讀走 `canReadMedia` → 擁有筆記是否仍在網站上（`snapshot_media`），所以下架後頁面與圖片網址同時消失；靜態主機打包時用同一個檢查（`mediaBundle.ts`）。私人筆記不在已發布集合裡，它自己的頁面與筆畫不會進快照（被已發布筆記嵌入的那張圖例外，見下一節）。
- **畫法**：每頁是整張紙（寬 1000、從 x=0 起，高度到最後一筆再留邊，最多到頁高），底色固定淺色紙（`INK_PAPER_COLOR`）。筆跡顏色是照淺色頁存的（深色模式在畫面上才反相），所以紙一律淺色；紙畫在 SVG 裡，不靠 CSS，RSS 閱讀器、zip 與靜態主機看到的一樣。
- **頁面**：`MarkdownRenderer` 只在收到 `handwritingAlt`（網站的 `makeSiteMarkdown` 才傳）時認得位址上的記號，加上 `md-image--ink-page`（`MarkdownRenderer.css` 讓它滿寬、頁間留距）並給網站語言的 alt；App 的 renderer 與使用者自己寫的圖不受影響。網站上所有圖片本來就是 `loading="lazy"`，所以第二頁起是 lazy。RSS 內文只放第一頁（`withoutHandwritingPages`），alt 同樣依網站語言；文章封面與分享圖不取手寫頁（SVG 不是分享圖，也避免跟內文重複）。搜尋索引只讀標題與文字，圖片沒有文字，不受影響。

## 嵌入的圖跟著筆記走（業主 2026-11-20，參考 Quartz）

業主看到 9 篇已發布的筆記整頁只有「(private)」：內文是 `![[2025-12-16 05.51.08.excalidraw]]`，嵌入的是匯入的 Excalidraw 手寫，放在「只有我」。
舊規則「嵌入的東西沒發布就變佔位字」技術上正確但不好用。Quartz 的做法：已發布筆記嵌入的圖跟著內容一起發布，隱私的界線是整個排除的資料夾；Excalidraw 發布成圖，不是頁面。
Onden 照這個做，但保留發布前確認：

- **什麼會出去**：已發布筆記裡的 `![[手寫]]`（整張）或 `![[手寫|ink=頁@x,y,w,h]]`（一塊區域），發布當下凍結成**那一張圖**，存在嵌入它的筆記上（`pictures: [{ key, source_node_id, svg }]`），
  內文裡的嵌入換成 `![label](onden-picture:<key>)`，只留作者自己寫的 label。手寫本身**沒有頁面、標題、slug、連結**；區域以外的筆畫、其他頁、它的文字與名字都不進快照
  （`drawingEmbeds.ts carryEmbeddedPictures`，在 redaction 之前跑；測試 `publishDrawingPictures.integration.test.ts` 對整份快照與服務出去的內容檢查）。已發布的手寫被嵌入也走同一條路，
  所以「圖從哪來」只有一個規則；舊快照存在手寫自己節點上的 `drawing_svg`／`drawing_regions` 在下一次發布前照舊讀。
- **誰的圖可以出去**（`publishedSet.ts pictureSourceIds`，與頁面共用 `spine/spaceScope.ts` 的 `SITE_OWNED_SPACE_SQL`）：沒有標「不發布」、沒被刪、沒隱藏、不是系統筆記，
  且不在工作區擁有者以外的人的個人空間；發布當下另外要求發布者讀得到（`readableAmong`），沒有發布者身分時只帶已發布集合裡的手寫。
- **一般連結不變**：`[[手寫]]` 指到不在網站上的筆記，照舊變成佔位字；PDF 筆記不畫（伺服器沒有 PDF 繪圖），嵌入 PDF 照舊是佔位字，PDF 檔也不發布。貼上的圖片（`/api/media/…`）照舊走媒體規則。
- **下架即時**：服務時（`servedSite.applyTakedown` → `takenDown.servedPictureSources`）每張圖再查一次 `pictureSourceIds`，手寫標「不發布」、被刪或搬到別人的空間，圖立刻變回佔位字；
  嵌入它的筆記下架，圖跟著筆記一起消失。照「拿下來的內容不會自己回來」，讓圖下架的同一個交易裡（`recordTakedowns`）把手寫記進快照的 `pictures_taken_down`，放回之後要等下一次發布；
  刪除手寫也會觸發靜態主機重推（網站模組的 `touchesSite` 認得「最新快照帶著它的圖」）。永久刪除時 `withoutNodes` 依 `source_node_id` 把那張圖從所有存著的快照拿掉。
- **一張多頁的手寫整份嵌入**：只畫第一頁，和 App 裡的嵌入看到的一樣（兩邊都用 `inkToSvg`）；其他頁不出去，對話框在那張圖旁寫「其他 N 頁不會公開」（`pages_not_shown`）。
  兩張長得一樣的手寫（例如一份和它的複本）在對話框是兩列，各自有「不公開」（`carriedPictures` 以手寫＋圖分組）。
- **簿記**：快照頂層另存一個小清單 `picture_sources`（`[{ source_node_id }]`，`pictureSourceList`），下架紀錄與網站模組的 `touchesSite` 只讀它，不在寫入交易裡掃整份含 SVG 的 payload；服務與預覽時拿掉。
- **引用一塊 PDF 頁**：網站畫不出 PDF 頁，嵌入照原樣交給一般規則（連結或佔位；PDF 上有人用筆寫過時，畫出框裡的筆跡）；框裡的字（`@onden/markdown` 的 `pdfAreaText`，讀被引用筆記的 `pdf_lines`）隨宿主筆記帶著（`quotes: [{ key, source_node_id, text }]`，內文裡留一個記號），
  只對**已發布的 PDF 頁**帶出（`carryEmbeddedPictures` 裡的 `quotePdfAreas` 先以原文位置查出，再和手寫圖記號在同一次改寫裡寫入，互不移位；有筆跡的 PDF 也照帶，接在筆跡圖後面），**每次提供時以還在網站上的頁面集合判斷**（`servedIds`／`taken_down`）：
  被引用的 PDF 頁標「不發布」、丟垃圾桶、或搬到個人／未開發布的空間，那行字立刻不出現、放回也要等下次發布；永久刪除時 `withoutNodes` 把它從快照拿掉。
- **讀者看到的**：`![手繪圖](data:image/svg+xml…)`，沒有 label 時 alt 用網站語言的字（`siteWords` 的 `drawingAlt`），不用手寫的名字；`pictures` 與手寫 id 不會出現在服務出去的內容。

## 中文網站、搜尋、資料夾頁（feat/site-zh-search-folders，業主 2026-11-20「功能與體驗能追上 Quartz」）

業主量到的網站（60 則繁中筆記、課程資料夾）是英文介面、搜不到中文內文、約 20 則空頁。原因與處理：

- **語言與簡介的根因在寫入端**：「建立第一個網站」（`modules/website/introSite.ts`）把 Onden 自己的 `INTRO_SITE_CONFIG`（品牌、副標、`locale: "en"`、產品簡介）整包寫進使用者的網站設定，而且蓋掉原有的值。現在只寫名稱、副標、主色，且只在使用者沒設時寫（`introSiteConfig`）；**語言與簡介一律不寫**。沒有語言的網站是 zh-TW（`siteLang`／`makeT` 同一預設）。
  已經被寫成英文的網站不會自動改回，要在設定 › 網站改語言（沒有 migration：無法分辨「選了英文」與「被寫成英文」）。
- **網站語言是使用者的選擇（業主 2026-11-20）**：設定 › 網站的語言選項顯示目前值（已被寫成英文的網站在這裡看得到，由業主自己改，不自動改）；從沒設過時預設跟著使用者的 App 語言（`accountSiteLocale`）。`<html lang>`、介面字、日期與搜尋索引語言都跟這個設定走，沒有第二套判斷。
  Pagefind 只在頁面語言是 zh／ja 時用 CJK 斷詞（`siteSearchIndex.test`：zh-TW 頁面查得到內文兩字詞、單字查詢不報錯），所以語言設成英文的中文網站，內文搜尋會受限，要把語言改成繁體中文。第一次發布時，發布對話框問一次網站語言（預設 App 語言，業主 2026-11-22；`usePublishReview` 的 `language`）：換一個就存成網站語言並重新預覽；沒換就照預覽的語言發布，並在發布前把它存下來，之後的發布（或另一種語言的裝置）不會退回自己的預設。之後改語言在設定 › 網站。
  結果的路徑放在 `<span data-pagefind-meta="path">` 的文字裡，不放屬性（Pagefind 以逗號與冒號切屬性值，標題可能有）。
  搜尋改成頁首的按鈕＋全螢幕面板（popover，Ctrl／⌘+K，點擊目標 44px；不支援 Popover API 的瀏覽器改成頁首下的一般區塊），腳本一執行按鈕就顯示；索引還沒建好時面板明說「搜尋還沒準備好」，不再整個藏起來。索引在發布後由 `site_bundle` 背景工作建，失敗會重試並出現在系統狀態。
- **簡介**：網站自己的 `description`，沒有就用首頁筆記的第一段，再沒有就不寫（`siteDescription`）。
- **日期**：`formatSiteDay`（`siteLocale.ts`）依網站語言寫（zh／ja「2026年11月20日」，en 仍是 ISO）。「更新於」的來源改為內容最後一次編輯（`services/history/bodyEvents.ts` 的 `lastContentEdits`：寫字或手寫的儲存事件，沒有就用建立時間）；
  快照的 `updated_at` 是這個值（單篇檢視只查那一篇），所以網站頁面、sitemap `lastmod`、RSS `pubDate` 一起改。移動、加標籤、匯入或修復造成的 `content_nodes.updated_at` 變動不算。
- **資料夾頁**：沒有正文、底下有筆記的筆記，頁面列出底下的筆記（標題、日期、第一行）；有正文又有底下的筆記時，正文之後接「這篇底下的筆記」。沒有正文也沒有底下的筆記（例如內容只是 PDF）顯示「這一頁沒有文字內容」，不再是空文章。首頁「最新一篇」跳過沒有正文的筆記。
- **分辨同名**：每個筆記頁有路徑列（麵包屑），搜尋結果帶 `path` 欄；清單中標題重複的筆記旁邊顯示所在資料夾（`pathIfAmbiguous`）。沒命名的筆記以正文第一行當標題（`lib/noteLabel.ts firstLine`，同 App），位址不變。首頁「最近 10 篇」其餘的收在「顯示全部 N 篇」（`<details>`，不用腳本）。
- **封面要自己選**：筆記屬性 `cover: true`（第一張圖）或 `cover: <圖片位址>`；第一張圖不再自動變封面（`coverOf`）。分享圖仍用第一張圖。
- **圖示**：沒設圖示的網站用名稱第一個字加主色的內嵌 SVG（`letterFavicon`），不再讓瀏覽器要 `/favicon.ico` 得到 404。

未做：漏掉 `]]` 的內嵌（`![[Pasted image …jpg`）照原樣當文字顯示；匯入與編輯器沒有標記它的地方，只回報。連到不公開筆記的佔位字跟著網站語言（中文「（未公開）」，見〈嵌入的圖跟著筆記走〉）。

### 文章的唯讀空間

網站只有一種版面（業主 2026-12-22：「我覺得之前的版本能刪了」）：左側是公開筆記樹，中間是內文，有三個以上章節的文章右側是目錄。首頁、標籤頁、最近更新、全站關係圖和找不到頁面的畫面共用左側的樹（`SpaceIndex`）。窄版由瀏覽器原生展開，不需要腳本。標題下、文末、首頁與標籤頁的內容仍是作者安排的盒子。

存過的設計和已發布的版本照原樣開啟，不需要遷移，也不改寫任何版本：

- `reading.space`（兩種版面並存時的開關）讀進來、原樣存回去，沒有任何地方讀它。有、沒有、`true`、`false` 畫出來一樣（`siteBoxes.test.tsx`、`designV3.test.ts`）。
- 盒子 `note.left`／`note.right`（舊版面的側欄）同樣保留、不畫；側註、可放置的目錄和檔案樹零件已移除。註腳在文末的註腳清單。
- 網站的 `style.preset`（氣質）與 `style.accent`（重點色）只剩舊版自由首頁（`legacy_home`）和投影片使用。網站其他頁面只看 `style.scheme`（深淺色），顏色與字體跟著發布者的 App（見下一節）。
- 舊版自由首頁是作者的內容：仍由 `usesLegacyHome` 判定，用它原本的風格畫（`styleCss(…, { oldHomePage: true })`，輸出與以前逐字相同，`look.golden.test.ts`），頁首照舊不列關係圖。

### 長得像 App（業主 2026-12-22：「我是希望能更像onden這個筆記軟體本身」）

網站頁面只有一個外觀來源，就是 App 自己的：

- **尺寸、間距、圓角、字體名稱**讀 `styles/tokens.css` 與 `theme-tokens.css`。網站把基礎字級設成 `0.875rem`（`pageVars`），預設等於 App 的 14px，讀者調大瀏覽器字級時整頁（含內文）一起放大。
- **筆記內文的排版**是 `components/noteText.css`，App 的筆記預覽（`ObsidianImport.css` 匯入）和網站（`SiteFrames.tsx` 匯入）用同一份。
- **清單日期的位置**是 `design.list_date`（`below`／`hidden`；沒有就是和標題同一行，舊版本照這個畫），隨發布凍結，`SiteFrames` 寫成 `data-list-date`，樣式在 `siteFrame.css`。清單裡的日期只寫月日（網站最新的那一年），更早的年份才寫年（`listDay`）。「沒設就往上找」只寫在 `@onden/site` 的 `inherit`／`choices.ts`。
- **顏色和筆記字體**存在每一版的 `design.app_look`。伺服器依序取（`buildCandidate`）：網站設定裡站主選的（存在草稿設計的 `app_look`）→ 上一版已發布的 → 發布這次帶來的。所以第一次發布帶入發布者 App 當下的設定（`homePublishBody` 每次都帶兩個顏色種子與筆記字體，`lib/appLook.ts`），之後換一台裝置發布不會改變網站；要改在網站畫面的「外觀」改（`setup/SiteLookChoices.tsx`）。任何來源都用 `cleanAppLook` 清過（不是 `#rrggbb` 或不認得的字體就用預設，因為它們會變成 CSS）。顏色種子經 `appTokens` 算出深淺兩套 `--ac-*`。
  - 這個欄位出現以前的版本沒有，畫成 App 預設。
  - 左欄的筆記樹只在已發布筆記有層級時出現（沒有層級時它和首頁的清單一樣）；沒有樹也沒有標籤就沒有左欄。
  - 裝在電腦上的字體（「更多」裡挑的）送不到讀者手上，改用最接近的內建字體。
  - 黑體、明體的 Noto 字型檔跟著網站與下載版提供（瀏覽器只下載頁面用到的切片，下載 ZIP 會大幾 MB）。楷體（45 MB）與等寬的中文字形用讀者裝置自己的字。
- **舊版自由首頁**不跟 App：`styles/site-tokens.css` 改為只套在它身上（`html.onden-old-home`）。
- App 改版（token 或 `appTokens` 公式）後，網站部署新版時外觀跟著改；顏色種子與字體停在網站存的那一份。

側欄有公開筆記樹和其下的標籤（`#名稱` 與篇數，只列有標籤頁的標籤）。不搬過去的：編輯按鈕、屬性、新增、排序、同步狀態、收件匣，以及標籤的色點（快照沒有）。

獨立封面由共用 GFM 語法樹判定。只移除第一個僅含封面圖片且網址完全相同的頂層段落，保留段落中的圖片、引文、清單與程式碼。

文章以移除重複篇名與獨立封面後的正文產生目錄，採用和筆記預覽相同的第一到三級非空標題。滿三個才顯示，篇名和目錄本身都不計入。正文、章節數和同名錨點共用同一份文章資料。見 `siteFrames.test.tsx` 和 `siteHeadingParity.spec.ts`。

目錄連結保留可見的章節名稱，並以與 App 共用的 `HeadingBar` 在首行標示層級。裝飾線不改變連結名稱或錨點。

長文在公開頁及下載版用 `SiteContents.astro` 增強原生目錄。每個連結依渲染後的錨點對應正文，重名也各有位置。沿用 App 的 `activeHeadingIndex`，第一個標題到達閱讀區之前不標示章節。文末章節無法捲到頂部時，以可見的跳轉目標為準。目錄只在自己的欄內捲動，不改瀏覽紀錄或焦點。關閉腳本後仍可點選原有章節連結。

公開筆記樹由 `SpaceNotes` 繪製。首頁、標籤頁與最近更新共用 `SpaceIndex`，只加導覽、保留作者的盒子順序。首頁介紹沿用 `introNoteOf`，標題開啟同一則公開筆記。舊版自由畫布仍由 `usesLegacyHome` 判定並維持原樣。

空間筆記樹只從 `noteTree` 的公開結果建立。`treeLinks` 在產生連結時從子層往上標記目前文章路徑，`TreeList` 依標記輸出原生展開狀態。載入下一頁會依該頁的位置重新計算。空間筆記樹的標題每層向內移 16 像素，最多八次。標題使用 0.8125rem，隨讀者的根字級縮放。可展開的父篇字重為 600，其餘標題為 400。切換文章只移動目前頁的標記，不改字重。展開箭頭使用側欄內側的空間，與標題各有獨立的點擊範圍。觸控裝置上若整棵樹都沒有子筆記，連結的左內距會補足箭頭的位置，讓第一層文字維持對齊，留白仍可點擊。桌面文章標題採用 App 預設的 38 比 17 字級比例，基準使用網站自己的正文大小。

啟用腳本時，`SiteContents.astro` 在筆記樹第一次顯示後，依 `aria-current=page` 把正在閱讀的文章帶入左欄可見範圍。手機等讀者展開清單才定位。只捲動清單一次，保留正文的章節跳轉、焦點與之後手動捲動的位置。停用腳本時仍沿用原生展開路徑及連結。見 `sitePages.spec.ts`。

讀者端的 `SitePreferences.astro` 沿用網站深淺色開關的裝置儲存。筆記樹以網站地圖的完整網址區隔同一主機不同路徑的副本，只保存讀者手動展開的公開父筆記識別碼，不記標題、內文或瀏覽紀錄。`rememberBranches` 只對現行公開樹上仍有子項的分支恢復偏好，移除失效的識別碼。它先保留目前文章路徑再套用偏好，最後才開始監聽讀者的改動。歷史文章沿用該版原生樹，不會覆寫現行偏好。下載副本放到靜態主機時遵守同一規則。腳本或儲存無法使用時，原生控制仍可操作。

正文的巢狀清單只在整份清單結束後保留段落間距。子清單前後沿用筆記預覽的項目間距，編號、項目符號與核取方塊各自保留。

長標題與主題用同一套斷行規則。無空白的長字串可以在欄內換行，主題清單保留篇數寬度。長程式碼只在程式區內橫向捲動。

觸控螢幕上，文章的標籤連結和標籤頁清單、表格的篇名連結至少有 44 × 44 像素可點。窄版清單的日期在標題第一行的右邊，日期左邊整欄都能開啟文章。見[短標籤來回驗收](../../packages/frontend/e2e/fullstack/siteTagTouch.spec.ts)。

預設資訊列只為仍在公開清單裡的文章補上標籤連結，依據是 `takeDownDesign` 過濾後的 `tag_pages`。標籤頁仍以作者的 `tag.desc`、`tag.list` 和 `tag.end` 繪製。下載站只提供現行標籤頁，所以歷史文章用原版標籤名稱找到當時的標籤識別碼，再用同一識別碼查現行公開網址。標籤改名後仍然能連到新頁，已撤下的頁面不再產生連結。
