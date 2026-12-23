# 提案：本機版 App 的筆記改存到不會被系統清掉的地方

> 狀態：提案（2026-12-02；查證與第一步已做，搬家還沒做）
> 完成後：歸檔
> 搬家做完時，現行規則寫進 [browser-app.md](../browser-app.md) §4、§12.3、§14。
> 來源：issue #2247（擁有者 2026-12-02「派出去修」）；實機紀錄在 PR #2194 的留言（note-64，Tab S9，Android 14，系統 WebView）。
> 標記：**【推論】**＝由原始碼推出、沒在裝置上重現；**【沒驗證】**＝動工前要查。Chromium 行號取自 `chromium/chromium` 的
> `main`，commit `01cf5778483cd3f77d4b1d70324d93a9361db178`（2026-12-01 取得）。

## 1. 問題

本機版 App（`com.onden.local`，PR #2194 用 `edition=local` 打包的 Android 殼，網頁是 `dist-browser`）把**唯一一份**筆記放在系統 WebView 的網站儲存裡：

| 放什麼 | 在哪 | 程式 |
| --- | --- | --- |
| 整份資料庫副本（PGlite 的 tar） | OPFS `onden-browser-app/slot-a|slot-b`＋`current`；OPFS 不能用時 IndexedDB `onden-browser-app` | `packages/backend/src/browser/snapshotStore.ts` |
| 副本之後的每筆修改（修改紀錄） | IndexedDB `onden-browser-journal` | `packages/backend/src/browser/journal.ts` |
| 上傳的圖片與檔案 | 與副本同一種家（OPFS 目錄或 IndexedDB） | `packages/backend/src/browser/mediaStorage.ts` |
| 頁面的本機鏡像與待送修改 | IndexedDB、localStorage | `packages/frontend/src/lib/localDb`、`lib/writeQueue.ts` |

實機：`navigator.storage.persisted()` 是 false，`persist()` 也回 false。擁有者已經不用 Obsidian，這些資料若被清掉就沒有別的副本。

## 2. 查證（附來源）

### 2.1 WebView 為什麼拒絕 `persist()`

- 網頁的 `navigator.storage.persist()` 在 Blink 是一次 `PERSISTENT_STORAGE` 權限請求：
  `third_party/blink/renderer/modules/quota/storage_manager.cc:120`（`persisted()` 查同一個權限：`:145`）。
- WebView 的權限管理把 `PERSISTENT_STORAGE` 列在「沒有實作」那一組，一律回 `DENIED`：
  `android_webview/browser/aw_permission_manager.cc:393`（同一個 `case` 組在 `:416-421` 記 `NOTIMPLEMENTED()` 並設 `PermissionStatus::DENIED`）；
  查詢狀態時也是 `DENIED`：`:587`（同組 `return PermissionStatus::DENIED;` 在 `:608`）。
- 所以「不答應」不是 WebView 評估過這個 App 之後的決定，而是**這個環境永遠不會答應**；在 App 裡放「請瀏覽器長期保留」的按鈕不會有用。
- App 端也沒有別的開關：WebView 的 `GetSpecialStoragePolicy()` 固定回 `NULL`（`android_webview/browser/aw_browser_context.cc:468-470`，註解：「Extensions」「Apps」不支援），
  所以也沒有「這個來源不限量／不清除」的政策可設。【沒驗證】Android 的公開 `WebStorage`／`WebSettings` API 沒有對應的設定（只看過文件目錄，沒逐一查）。

### 2.2 會不會被 Chromium 的配額管理清掉：**會**

- WebView 用 content 層預設的配額設定：`content/browser/storage_partition_impl.cc:3571` 呼叫 `storage::GetNominalDynamicSettings`；
  其中「應保留的空閒空間」預設是 2 GB 與磁碟 10% 取小（`storage/browser/quota/quota_features.cc:29-34`），整池上限 80%（`:26-27`）。
- 清除機制在 WebView 裡會啟動：資料庫開好後幾分鐘排一次 `StartEviction`（`storage/browser/quota/quota_manager_impl.cc:1809-1811`、`:1879-1881`），
  寫入遇到磁碟滿也會觸發（`:2094-2099`）；`StartEviction`（`:2132`）只有在 `eviction_disabled_` 時才不做，WebView 沒有設定它（【推論】：`android_webview/` 裡沒有呼叫它的地方，只用 GitHub 鏡像的檔案看過，沒有全庫搜尋）。
- 一輪清除算兩個缺口取大：用量超過整池 70%，或**空閒空間少於「應保留」的部分**（`storage/browser/quota/quota_temporary_storage_evictor.cc:152-157`）；
  只在「用量不到缺口一半」時放過（`:160-164`，係數在 `:26`）。
- 挑誰清：最久沒用的、`persistent = 0` 的 bucket（`storage/browser/quota/quota_database.cc` 的 `GetBucketsForEviction`，SQL 在 `:640-642`）；
  預設 bucket 只有政策說「持久／不限量」時才跳過（`:660-666`），而 WebView 的政策是 `NULL`（上一節），所以**我們唯一的來源會被選中**。
  IndexedDB、OPFS、Cache Storage 都在這個來源的預設 bucket 裡，一次清掉。
- 結論：當裝置空閒空間低於 min(2 GB, 磁碟 10%)，而 Onden 的用量至少是缺口的一半（實機約 130 MB，缺口 260 MB 以內就會中），WebView 可能把整份筆記、修改紀錄與檔案一起刪掉。
  【推論】沒有在裝置上把空間塞滿重現；Tab S9 目前空間充足，所以實機「強制關閉再打開還在」與這個結論不衝突。

### 2.3 Android 系統清空間會不會動到：**不會**（資料不在 `cache/`）

- WebView 的資料夾是 App 的資料目錄（`DIR_ANDROID_APP_DATA`）加上相對路徑：`aw_browser_context.cc:153`（`BuildStoragePath`，`:944-951`）；
  只有 HTTP 快取放在 App 的快取目錄（`DIR_CACHE`）：`:154`（`BuildHttpCachePath`，`:133-143`）。
- Android 只對快取目錄說「系統需要空間時會自動刪」：[`Context.getCacheDir()`](https://developer.android.com/reference/android/content/Context#getCacheDir())
  「The system will automatically delete files in this directory as disk space is needed elsewhere on the device.」
  `getFilesDir()` 沒有這句；它與整個資料目錄只在解除安裝或使用者按「清除儲存空間」時消失。
- 所以危險來自 2.2（WebView 自己的配額管理），不是 Android 的快取清理。

### 2.4 依結果走哪條路

issue 的分歧點是「會不會被清」。答案是**會**，所以不能由殼宣告「這裡的儲存是持久的」；唯一的資料副本要搬到 App 自己的檔案（`getFilesDir()`）。
搬家一張 PR 做不完（四種資料、兩條執行緒、要實機量測），本 PR 只做查證、本文件與下面第 4 節的第一步。

## 3. 搬家：比較兩種做法

共同前提：檔案放 `Context.getFilesDir()` 底下的 `onden-local/`（2.3：不會被系統清；解除安裝或清除儲存空間仍會消失，所以備份提醒照舊）。
共同難處：Capacitor 外掛只能從**頁面**呼叫（`window.Capacitor` 的橋），而資料庫副本、修改紀錄、檔案是 **worker** 寫的（`packages/backend/src/browser/worker.ts`），
所以兩案都要多一段「worker 把要寫的位元組交給頁面、頁面交給外掛、外掛寫好才回答」的訊息。

| | A：官方 `@capacitor/filesystem`（9.0.0，MIT） | B：殼裡自己寫一個外掛（像 `ShareIntentPlugin.java`） |
| --- | --- | --- |
| 位置 | `Directory.Data` 就是 `filesDir`（`LegacyFilesystemImplementation.kt:54`） | 自己用 `getFilesDir()` |
| 位元組怎麼過橋 | `writeFile` 的 `data` 是字串（`FilesystemMethodOptions.kt:93`），二進位要 base64：未壓縮副本約 60 MiB → 約 80 MiB 字串；壓縮副本約 6 MiB → 約 8 MiB | 一樣是 Capacitor 的 JSON 橋，同樣要 base64；但可以分段送、在 Java 端串成一個檔 |
| 「寫好」的意思 | 寫入交給 `ionfilesystemlib`，有沒有 `fsync`、是不是先寫暫存檔再換名【沒驗證】 | 我們自己定：寫暫存檔 → `FileDescriptor.sync()` → `rename` 蓋掉，然後才回答。這正是 `SnapshotStore.write`「resolve 時已落盤、寫到一半掛掉不壞上一份」的契約 |
| 修改紀錄（每筆小寫入） | `appendFile` 可用，但同樣不保證落盤 | 一個 `append` 方法，寫完 `sync()` 才回答 |
| 維護 | 跟著 Capacitor 升版；多一個套件（MIT，`npm run notices:check` 可過） | 自己的 Java，約 150 行與它的單元測試（`gradlew test` 已在 `android-apk.yml` 跑） |

**建議 B**：A 唯一的好處是不用寫 Java，但它省掉的正是我們最需要說清楚的保證（落盤、原子取代）；那兩件事一旦含糊，本來想修的「資料留不住」只是換個地方發生。
A 的 base64 與只能在頁面呼叫的限制，B 也有，所以 A 沒有省掉其他工作。實作前要在 Tab S9 量：壓縮副本（約 6 MiB）分段過橋的時間，超過 1 秒就把殼的副本格式定為 gzip（`SnapshotStore.copyFormat`）。

## 4. 這張 PR 做的第一步（已實作、已測試）

**一個開關回答「能不能請人保留這些資料」**，所有說到「保留」的畫面都讀取殼在載入網頁前提供的平台資訊：

- `packages/frontend/src/lib/storagePersist.ts`：`StorageKeeper` 是 `"browser"`（網頁：用 `persist()` 問，可能答應）或 `"android-webview"`（App：問了永遠是不，空間不夠時可能被清，見 2.1、2.2）。
  `localPlatform`（讀取 Capacitor 橋接）、`thisPageStorageKeeper`（同一份 `dist-browser` 同時是網頁試用版與 App，所以在執行時問 Capacitor 平台）、
  `requestPersistentStorage` 在 App 裡直接回 false 不去問、`storageStatus` 多回 `keeper`。
- 畫面：試用版說明（`browserApp/TrialNotice.tsx`）在 App 裡說「這台裝置空間不夠時，系統可能清掉這個 App 裡的筆記。請備份以防萬一。」，**不再出現**「請瀏覽器長期保留我的筆記」按鈕（它在 App 裡永遠失敗）；
  帶入筆記的畫面（`browserApp/BringNotes.tsx`）同一句話；診斷資訊（`lib/browserAppDiagnostics.ts`）寫「長期保留：否（Android App 無法要求保留…）」。網頁版照舊。
- 測試：`packages/frontend/src/test/storageKeeper.test.tsx`、`BringNotes.test.tsx`（App 說系統可能清掉、沒有按鈕；網頁仍說瀏覽器沒答應、仍有按鈕，負對照）。

搬家做完時，App 的答案改成第三種（例如 `"app-files"`：筆記在 App 自己的檔案裡，不會被清），同一批畫面就會改說「已保存在這台裝置」，不必再找一次哪些地方在講保留。

## 5. 之後的批次（每批一張 PR，照順序）

1. **原生儲存外掛（B）與它的 Java 單元測試**：`write`（暫存檔＋`sync`＋換名）、`append`、`read`（分段）、`list`、`remove`；只有本機版殼登記（`MainActivity.registerPlugin`）。不接到 worker。
2. **資料庫副本搬家**：`snapshotStore.ts` 加 `createAppFilesStore`（worker 經頁面轉給外掛）；開機時若 App 檔案裡沒有副本、OPFS／IndexedDB 有，就**先完整複製並讀回比對大小與內容摘要，成功後才改用新位置**，舊位置留著一個版本週期再刪。
   測試：寫入、關掉、重開讀得回來；舊位置的副本與 meta（`journalSeq`、`schema`）搬過去一筆不少；搬到一半中斷，下次開機仍讀舊的、重新搬。
3. **修改紀錄搬家**：`journal.ts` 改寫到外掛的 `append`；搬家時把舊 IndexedDB 裡 `journalSeq` 之後的每一筆照順序搬過去，數量與內容摘要相同才換。
4. **檔案搬家**：`mediaStorage.ts` 第三個實作；逐檔複製、比對大小、全部成功才換。
5. **宣告改為 `"app-files"`**，畫面改說「保存在這台裝置的 App 裡」；冒煙測試加「App 檔案」一列；`browser-app.md` 寫成現行規則，本文歸檔。

頁面的本機鏡像（`lib/localDb`）在本機版是第二份副本（`browser-app.md` §4），丟了會從 worker 重建，不搬。

## 6. 範圍外但同一類

一般版 Android App（`com.onden.app`）的本機鏡像與待送修改也在同一個 WebView 的 IndexedDB，2.2 同樣適用；離線時的修改在送出前只有那一份。
本文的外掛做好後可以共用，但待送修改的契約在 `lib/writeQueue.ts`，要另開 issue 評估，不在這一串裡順手改。
