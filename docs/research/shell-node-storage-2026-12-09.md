# Android 外殼當節點：資料放在哪、什麼情況下會不見（2026-12-09）

> 狀態：提案
> 完成後：歸檔
> 上層：[手機節點提案](../architecture/proposals/phone-pglite-node-2026-11-30.md) §3.1（業主 2026-12-09：「先走 App 外殼」）、[瀏覽器版](../architecture/browser-app.md) §4、[傳輸提案](../architecture/proposals/own-node-transport-2026-11-22.md) 第 11 批。
> 標記：**【查證】**＝附來源；**【實測】**＝這次跑過、輸出在第 5 節；**【推論】**＝由前兩者推出、沒跑；**【沒驗證】**＝要在模擬器或業主裝置上跑才知道。

## 0. 結論（先看這裡）

1. **資料在哪**：外殼的本機版（`com.onden.local`）跑的就是瀏覽器版。PGlite 的存檔放在 WebView 裡 `http://localhost` 這個來源的儲存：整份副本在 OPFS 的 `onden-browser-app/`（`slot-a`／`slot-b`＋指標 `current`，`packages/backend/src/browser/snapshotStore.ts`），寫入日誌在 IndexedDB（`onden-browser-journal` 等）。WebView 把這些放在 **App 自己的資料夾**底下【查證：Chromium 的 WebView 架構文件】，也就是 `/data/data/com.onden.local/` 裡；確切的子資料夾（大概是 `app_webview/Default/File System`、`IndexedDB`）【沒驗證】，`shellStorageCheck.mjs` 第 1 步用 `run-as` 印出來。
2. **App 私有：是**【查證】。內部儲存其他 App 讀不到，Android 10 起加密。
3. **會不會不見**，逐件（第 2 節有來源）：

   | 事件 | 結果 | 依據 |
   | --- | --- | --- |
   | 使用者在設定裡「清除快取」、WebView 的 HTTP 快取被清 | **留著**：只清 `cache/`，網站資料不在那裡 | 【查證】Android 只把 `getCacheDir()` 當快取；【實測】桌機 Chromium 刪掉所有快取資料夾，標記筆記還在，負對照刪掉儲存資料夾就不見（第 5 節）；WebView 上【沒驗證】 |
   | 系統空間不足 | **不確定**。Android 本身只清快取資料夾；但 WebView 裡的 Chromium 有自己的配額管理，`persisted=false` 時能不能清「盡力保存」的來源，沒有官方說法；Capacitor 自己的儲存指南警告「空間不足時 OS 可能回收 WebView 的儲存」 | 【查證】Android；【沒驗證】WebView 配額；Capacitor 指南（這個雲端環境連不到它的網站，引的是搜尋摘要） |
   | App 更新 | **只有同一把簽章才留得住**。簽章不同，`adb install -r` 被拒，只能解除安裝再裝 ＝ 資料全刪。**今天的 `android-apk.yml` 每次用 runner 上新生成的 debug 金鑰簽**，所以兩次建置之間不能更新 | 【查證】Android 簽章文件；【推論】workflow 沒有 `signingConfigs`、沒有金鑰 secret |
   | 來源改了（`androidScheme`、`hostname`、`server.url`） | **看起來不見**：新來源是另一份空的儲存，舊的還躺在旁邊 | 【推論】瀏覽器的儲存以來源分隔；這次加了守門 `shellOrigin.guard.test.ts` |
   | 換手機（裝置對裝置轉移）、雲端自動備份 | **會被複製**：`allowBackup="true"` 而且沒有排除規則，WebView 資料夾（`root` 範圍）會跟著走；雲端備份超過 25 MB 就不備份，裝置對裝置的轉移文件沒寫上限。新手機上出現**同一個節點編號**的副本，就是傳輸提案的「分身」（N5） | 【查證】Auto Backup 文件；【推論】分身 |
   | 使用者「清除儲存空間」或解除安裝 | **全部不見**（使用者明說的動作） | 【查證】 |

4. **判斷**：App 私有確定；「持久」不能說可靠——更新有一個確定的洞（簽章），空間不足沒有保證，換手機會出分身。所以**節點模式的其他東西先不要蓋在 WebView 儲存上**，先做第 3 節的四件前置，並在模擬器跑 `shellStorageCheck.mjs`。如果第 4 步（空間不足）資料不見，或業主要比「Chromium 怎麼想」更硬的保證，就換第 4 節的替代方案（存檔改寫到 App 的 `filesDir`）。
5. **這次沒做到**：這個雲端環境沒有 KVM、`dl.google.com` 被擋（取不到 Android SDK 與系統映像），所以**沒建 APK、沒開模擬器**；第 5 節只有桌機 Chromium 的結果。腳本與步驟寫好了，交給筆電上的工作階段跑（第 6 節）。

## 1. 今天的存法（main，`3e9e55c5`）

- 外殼：`packages/frontend/capacitor.config.ts`，`ONDEN_SHELL_EDITION=local` 時 `appId` 是 `com.onden.local`、頁面是 `dist-browser`、`androidScheme: "http"`（來源 `http://localhost`）。
- 存檔：`snapshotStore.ts` 先試 OPFS，不行退 IndexedDB；寫入日誌 `journal.ts` 在 IndexedDB。#2195（開著）把「每次整份」改成「整份映像＋變更紀錄」，存的位置一樣是這個來源的 OPFS／IndexedDB，所以本文的結論不受它影響。
- 頁面開機時呼叫 `requestPersistentStorage()`（`BrowserAppShell.tsx`），試用版面板會說瀏覽器答應了沒有（`TrialNotice.tsx`）。WebView 對 `persist()` 怎麼答【沒驗證】；note-64 在平板外殼量到配額 10.9 GB，沒記 `persisted`。
- Android 設定：`AndroidManifest.xml` 的 `allowBackup="true"`、沒有 `dataExtractionRules`／`fullBackupContent`；`build.gradle` 沒有 `signingConfigs`、`versionCode 1`。

## 2. Android 的規則與來源

- **內部儲存私有、加密，解除安裝就刪**：「The system prevents other apps from accessing these locations, and on Android 10 (API level 29) and higher, these locations are encrypted.」「When the user uninstalls your app, the files saved in app-specific storage are removed.」——[Access app-specific files](https://developer.android.com/training/data-storage/app-specific)
- **系統只在空間不足時清快取資料夾**：「When the device is low on internal storage space, Android may delete these cache files to recover space.」（指 `getCacheDir()`）——同上。
- **WebView 用 App 自己的資料夾**：Chromium [WebView Architecture](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/architecture.md)（每個 App 各自的 cookie 與網路快取）；Chromium 開發者也說不要依賴這個資料夾的結構（[chromium-discuss](https://groups.google.com/a/chromium.org/g/chromium-discuss/c/1RHmdhGj8X4/m/d4swyouHCAAJ)），所以本文只把路徑當觀察，不寫進程式。
- **WebView 儲存可能被 OS 回收**：Capacitor 的[儲存指南](https://capacitorjs.com/docs/guides/storage)說 OS 在空間不足時可能回收 WebView 的 local storage，Android 上可以用 persisted storage API 把 IndexedDB 標成持久；建議大量資料用 SQLite。【沒驗證】這個雲端環境連不到 capacitorjs.com，內容取自搜尋結果摘要，動工前要有人打開原文核對。
- **更新必須同一把簽章**：「When the system is installing an update to an app, it compares the certificate(s) in the new version with those in the existing version. The system allows the update if the certificates match.」debug 金鑰由建置工具在 `$HOME/.android/debug.keystore` 產生——[Sign your app](https://developer.android.com/studio/publish/app-signing)。GitHub 的 runner 每次是乾淨的家目錄，所以每次一把新的【推論】。
- **自動備份與換手機**：預設備份 `getFilesDir()`、`getDir()` 等「大部分 App 資料夾」，排除 `getCacheDir()`、`getCodeCacheDir()`、`getNoBackupFilesDir()`；雲端每個 App 25 MB，超過就不備份；Android 12 起用 `dataExtractionRules` 分 `<cloud-backup>` 與 `<device-transfer>`；某些廠商的裝置上 `allowBackup="false"` 不擋裝置對裝置的轉移；文件也建議排除「裝置自己產生的識別碼」——[Back up user data with Auto Backup](https://developer.android.com/identity/data/autobackup)。

## 3. 節點模式打開前的四件前置（這個 PR 不做，都不影響今天的任何人）

1. **固定的簽章**：本機版用一把固定的金鑰簽（放在 repo secret，由業主建立；workflow 有 secret 才用，沒有就照舊）。沒有這件，每次更新都是「解除安裝再裝」＝節點資料全刪。
2. **不讓備份與換手機複製節點**：`dataExtractionRules` 的 `<cloud-backup>` 與 `<device-transfer>` 都排除 WebView 的資料夾（Android 11 以下用 `fullBackupContent`）。換手機時新手機重新加入（傳輸提案第 3.5 節），不是帶著舊編號出現。
3. **來源不准動**：這次的 `shellOrigin.guard.test.ts` 釘住 `androidScheme: "http"`、沒有 `hostname`、沒有 `server.url`（兩個版本都釘：正式 App 的本機鏡像也在那個來源）。
4. **模擬器跑過 `shellStorageCheck.mjs` 全部 `kept: true`**，特別是第 4 步（空間不足開著一分鐘）；並記下 WebView 對 `persisted()` 的回答。

## 4. 如果 WebView 儲存不夠可靠：替代方案

不換資料庫，只換「整份映像與變更紀錄存到哪」：PGlite 照舊跑在 WebView 的記憶體裡，`snapshotStore`（#2195 之後是它的 `StorageBackend`）多一種實作，寫到 App 的 `filesDir`。`filesDir` 只有 Android 本身管，不經 Chromium 的配額與回收。

| 草圖 | 怎麼做 | 好 | 不好 |
| --- | --- | --- | --- |
| A. Capacitor Filesystem 外掛（`Directory.Data`） | JS 呼叫 `writeFile`／`appendFile` | 現成、MIT 授權 | 資料要 base64 跨橋；71 MB 的整份映像要分塊、慢；新依賴（要過 `notices:check`） |
| B. 原生 SQLite（`@capacitor-community/sqlite`） | 把映像與紀錄存成 blob 列 | 現成 | 我們的資料庫是 PGlite，SQLite 只能當容器，沒比 A 好；換成 SQLite 當資料庫等於換掉整個後端，不考慮 |
| C. 自己的小外掛：`filesDir` 裡的檔案、按位元組範圍寫 | Java 約百行；介面對齊 #2195 的「路徑＋範圍」 | 最貼合 #2195 的變更紀錄；沒有 base64 的整份搬運 | 要寫原生程式與它的測試 |

建議：先 A 驗證「只換存放處」的接縫（變更紀錄只有幾十 KB，A 夠用），整份映像的成本量過再決定要不要 C。兩者都在第 3 節第 1、2 件之後才有意義（簽章與備份規則一樣適用於 `filesDir`）。

## 5. 這次跑了什麼（雲端容器，桌機 Chromium，不是 Android）

`npm run build:browser` 之後，在 `packages/frontend`：

`node e2e/browser-app/bench/shellStorageCheck.mjs --desktop`（一個 Chromium 設定檔資料夾當成「App 的資料夾」）：

```
1 marker written: {"saved":true,"storage":{"persisted":false,"quotaMB":10286.2,"usageMB":46.2,"opfs":{"slot-a":46.2,"media":"dir","current":0},"indexedDb":["onden-browser-journal","onden-fs-handles","onden-journal","onden-storage","onden-trial-mark"],"store":"opfs"}}
1 profile layout (KB): {"Cache":33451,"Code Cache":6929,"DawnGraphiteCache":544,"DawnWebGPUCache":544,"File System":47318,"GPUCache":544,"IndexedDB":8,"Local Storage":6,"Service Worker":8,"Session Storage":0,"WebStorage":40}
2 restart, same origin: {"kept":true}
3 HTTP cache cleared and cache folders deleted: {"deleted":["Cache","Code Cache","DawnGraphiteCache","DawnWebGPUCache","GPUCache"],"layout":{"File System":94676,"IndexedDB":10,"Local Storage":6,"Service Worker":8,"Session Storage":0,"WebStorage":40}}
3 after clearing the cache: {"workerUp":true,"kept":true}
negative control: storage folders deleted: {"deleted":["File System","IndexedDB"],"workerUp":true,"kept":false}
```

讀法：資料庫的副本在 `File System`（OPFS），快取資料夾全刪了標記還在；把 `File System` 與 `IndexedDB` 刪掉，標記就不見——檢查本身會失敗，不是永遠說「還在」。

`node e2e/browser-app/bench/shellNode.mjs --desktop`（Pixel 5 視窗、沒有放慢 CPU；只證明腳本能跑，不是手機的數字）：

```
"storage": {"persisted": false, "quotaMB": 10286.6, "usageMB": 46.6, "opfs": {"slot-a": 46.2, "media": "dir", "current": 0}, "store": "opfs", …},
"saves": {"typingPace": {"p50": 82, "p95": 156, "max": 156}, "pausedPace": {"p50": 50, "p95": 74, "max": 74}, "benchNoteTrashed": true}
```

## 6. 交給有 Android 環境的工作階段

**模擬器（筆電或有 KVM 的 runner）**：建兩次本機版 APK（`ONDEN_SHELL_EDITION=local`，同一台機器建＝同一把 debug 金鑰；另外用兩台不同機器各建一個，可以看到第 2 步被拒），開一台 API 34 以上的模擬器：

```
node packages/frontend/e2e/browser-app/bench/shellStorageCheck.mjs --serial emulator-5554 --apk a.apk --apk-update b.apk --json out.json
```

它只肯在模擬器上跑（看 `ro.kernel.qemu`／`ro.boot.qemu`），會解除安裝 `com.onden.local`、清它的快取、把模擬器的磁碟塞到剩約 150 MB 再放掉。輸出貼回本文第 5 節。

**業主的手機或平板（業主自己跑，只量、不判斷）**：裝好本機版的 debug APK、開 USB 偵錯、關掉其他開著的 App：

```
node packages/frontend/e2e/browser-app/bench/shellNode.mjs --serial <adb devices 列出的編號> --background-min 10 --json phone.json
```

量冷開機（`am start -W` 與「worker 回應、畫面出現」兩個時間）、`persisted()` 與配額、存檔 p50／p95（打字節奏 0.6 秒一次、停頓節奏 1.5 秒一次，各 20 次）、App 與 WebView 繪製行程的記憶體（前景、背景 10 分鐘後），以及背景後行程有沒有被殺、回來是不是同一頁。它只碰 `com.onden.local`（試用資料，不是正式帳號），只寫一則「量測用（可刪）」，量完移到垃圾桶。
