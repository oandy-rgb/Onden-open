# 部署、回滾與備份（VPS）

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：scripts/maps/build-basemap.sh, scripts/deploy-vps.sh, scripts/backup-vps.sh, scripts/restore-vps.sh, scripts/rescue.sh, scripts/restore-drill.sh, scripts/join-dry-run.sh, packages/frontend/e2e/probe/prod-probe.mjs, packages/frontend/e2e/probe/probeLib.mjs

何時讀：要部署到正式 VPS、回滾、做或還原備份，或正式站／localhost 連不上、登入出現 `INVALID_ORIGIN` 時。
每次部署在 docs/deploy-log.md（未隨公開庫附上） 加一列。以下流程整理自 2026-09-28～10-22 的實際部署紀錄
（[原始流水帳](../archive/vps-tailscale-http-2026-09-28.md)）；細節與例外以該檔及 `scripts/backup-vps.sh` 為準。
沒有使用者在對話中明確要求「部署」，不要部署。

## 環境

- 主機 `oandy-vps`（NixOS，Docker、Tailscale）；公網只開 SSH，服務經 Tailscale。正式網址是 Tailnet HTTPS（`tailscale serve` 轉到 `127.0.0.1:5180`），
  `APP_URL`／`CORS_ORIGIN` 在 `/srv/onden/shared/.env`（模式 600，秘密不進 Git）。
- 目錄：`/srv/onden/releases/<完整 sha>/`（每次一份原始碼）、`/srv/onden/current`（指向目前 release，內含 `REVISION`）、
  `/srv/onden/shared/.env`、`/srv/onden/backups/`。Compose project 名稱 `onden-vps`，映像 `onden-vps-<backend|frontend>:latest`
  （`compose.yaml` 的 `image:` 預設是自架用的 ghcr 名稱；`shared/.env` 設 `ONDEN_IMAGE=onden-vps` 才保持這個名稱，見 [release.md](release.md)）。
- **「今天」的時區與換日時間**：擁有者在 設定 › 時間 設定工作區時區（IANA 名稱）與「一天從幾點開始」（0–6 點），存在 `workspaces.time_zone`／`day_start_hour`
  （migration 137），後端啟動時讀入、改設定時立即更新（`localDay.ts`、`services/workspaceTime.ts`）。環境變數 `ONDEN_TIMEZONE` 現在只是
  **工作區從沒設過時的預設**（再沒有就 UTC）；已經設過的工作區不再看它。Postgres 連線一律 `TimeZone=UTC`，日期運算在 SQL 裡明寫時區與起算小時，
  所以改設定不需要重啟、也不會有連線留著舊時區。部署時不必為時區設定動 `.env`；要確認線上用的是哪個，看設定頁或 bootstrap 的 `workspace.time_zone`／`timezone`。
- **`ONDEN_PEER_TRANSPORT`（自己的裝置之間的同步）預設開，正式站也是（業主 2026-12-19 決定：「全都開 然後默認打開」——伺服器、桌面版、瀏覽器版；推翻了原本「正式站不設、要開由擁有者另外決定」的規則。業主被告知正式文件說要關著、也被告知一台裝置加入正式站之後無法簡單收回，仍這樣決定）**。
  下一次後端部署起，正式站就是開的；**一個值只有一種意思，定義在一處**（`services/peerTransportSwitch.ts`）：**沒設、空值、`1`、其他任何字都是開；只有 `0` 或 `off`（不分大小寫、前後空白不影響）是關**。
  所以部署設定**不必**設它；要關，在 `shared/.env` 寫 `ONDEN_PEER_TRANSPORT=0` 再重建 backend（`compose.yaml` 把它原樣傳給 backend，不改程式；瀏覽器版、桌面版另見下）。`peer-test-centre.sh transport off` 寫的也是 `0`（空值現在是開）。
  - **開著對營運者意味著什麼**（部署前讀）：
    1. 三條配對路徑**不需登入就有回答**（`app.ts` 的 `PEER_PUBLIC_PATHS`）：`POST /api/peer/pair/request`（一台裝置要求被加入：寫一列、十分鐘後失效；伺服器同時最多 3 個未完成的請求，同一個來源位址十分鐘內最多 5 個，超過答 409 `peer_requests_full`；同一台裝置從同一位址再要求一次，取代自己前一個未完成的請求，不多占名額；內容欄位有長度上限、不認得的欄位一律拒收）、
       `POST /api/peer/pair/collect`（要同時有請求編號與那台裝置的祕密 S：錯的一律當成不存在，404；正確之前每次只比對雜湊，沒有逐位址限速，S 是 256 位元）、`GET /api/peer/node`（只回這台伺服器的節點編號，一次很小的讀取，不開啟任何東西）。
       這三條都不給任何人讀到筆記；真正加入還要擁有者登入後在已登入的頁面輸入裝置上顯示的六位數（`/pair/:requestId/confirm`，需要剛剛再確認過是本人，錯三次整個請求作廢）。nginx 對這三條沒有另外的限速，限制就是上面那些。
    2. **每個帶 `Authorization: Bearer` 的請求都會先看它是不是裝置憑證**（`ondp_` 開頭才查一次資料庫，MCP token 與其他文字不多查）；裝置憑證只能用在 `/api/peer/` 底下，其他路徑一律 401。
    3. 擁有者之外**還有第二個真人成員的工作區仍然不交換**：中心在每次交換（`/have`、`/pull`、`/push`、`/chunks`）和交出快照（`GET /api/peer/snapshot`）時檢查（`services/peerExchange.ts` 的 `assertOwnNodeTransport`，`peer_assumption_members`：未領取的邀請也算一個人）；配對本身不檢查，所以那樣的伺服器可以配對，但交換被拒；AI 助手與臨時工作階段不算人。
    4. 走 `onlyOnDuty`／`onDuty()` 的工作（RSS、外部行事曆、推播提醒、重複任務滾動、outbox 的對外效果如 GitHub 備份）每一輪多讀一次 `sync_peers`；沒有人加入時永遠是「這台跑」，行為不變。加入的桌面版可以由擁有者把有對外效果的工作移到那台（`services/dutyNode.ts`），伺服器那時停跑；設定 › 我的裝置有「改回這台伺服器跑」。
    5. **瀏覽器版要加入，伺服器的 `CORS_ORIGIN` 必須包含瀏覽器版的來源**（`scheme://host:port`，逗號分隔；[瀏覽器版](../architecture/browser-app.md)第 20 節），否則它讀不到伺服器的回答。桌面版不受 CORS 影響。
    6. 伺服器端的畫面：「我的裝置」第一列永遠是這台伺服器，接著是本人現在連著的瀏覽器與 app（和開關無關，`services/myDevices.ts`）；開關打開時擁有者再多看到加入過的電腦與「新增裝置」。
    7. 一台裝置加入之後**不能簡單收回**：移除（設定 › 我的裝置 › 移除）會讓它之後不再被收下，但它已經帶走的筆記已經在它那裡；它要再同步只能從頭重新加入。
  - 永久刪除重做第 1–6 批都合併的閘門已在 2026-12-14 打開（擁有者同意；「放回那天的日記」#2708、#2697 的回歸測試 #2710、#2633 的修正 #2712 進 `sync/next` 之後，只改一行的閘門 PR 把 `services/peerAdmission.ts` 的 `PERMANENT_DELETE_BATCHES_1_TO_6_MERGED` 改成 true；擁有者接受、不擋的後續見[提案](../architecture/proposals/permanent-delete-redesign-2026-12-03.md)第 7 節末）：開關打開時後端不拒絕啟動（`transportStartProblem`）。**不要設** `ONDEN_PEER_TRANSPORT_UNFINISHED_TEST`（只給兩行程的加入測試在它自己丟棄的資料庫上用）。
  - 桌面版：預設開；業主用環境變數 `ONDEN_PEER_TRANSPORT=0`（或 `off`）開 Onden 才會把關閉值傳給後端（`packages/desktop/src/backendProcess.mjs`，照抄 `peerTransportSwitch.ts` 的關閉值）。
  - 公開本機版網站也預設開啟裝置同步。初次開啟沒有歡迎筆記與今天的日記，使用者可以新增筆記或加入自己的裝置。巡檢須確認空白工作區的新增按鈕可用、背景程式有回應，再建立筆記、儲存並重載。
  - 瀏覽器版：開關在**建置時**決定（`scripts/build-browser.mjs`），不設就是開；`ONDEN_PEER_TRANSPORT=0 npm run build:browser`（或 `off`）建出關著的。**臨時使用（`?temp=1`）一律不是裝置**（`browser/peerNode.ts` `settlePeerSwitch` 把它關掉）。`--peer-test` 那份建置帶測試專用變數，**不要發布**。
  - 開著時，**第一次打開的桌面版與瀏覽器版（非臨時）在擁有者寫下第一筆東西之前不做任何自己的內容**：沒有範例筆記、沒有今天的日記、沒有歡迎筆記（`services/stampedJoin.ts` 檔頭：資料庫在「等另一台裝置的筆記」，`joinOfferedHere()`）；這是為了讓它之後還能整份接下另一台的筆記（加入要求資料庫裡沒有自己的寫入）。伺服器版不受影響。
- 同一台主機上另有**裝置同步測試中心**（compose project `onden-peertest`、`/srv/onden-peertest`、`127.0.0.1:5190`、tailnet `:8443`），見 [peer-test-centre.md](peer-test-centre.md)。兩邊的映像建置互相擋（主機沒有 swap）：`deploy-vps.sh build` 在測試中心建置中或跑每夜演練時（`/srv/onden-peertest/lock/owner` 以 `build` 或 `nightly` 開頭）拒絕，測試中心的建置也會等正式站的部署與建置；`deploy-vps.sh` 只動 `onden-vps-*`，不會動到它。
- nginx 容器掛載某個 release 內的 `docker/nginx/nginx.conf`。`deploy-vps.sh` 的 switch 與 rollback 自己比對：設定沒變且 nginx 在跑就重新載入；變了、掛載的那份 release 已經不在、或 nginx 沒在跑，就先在拋棄式容器跑 `nginx -t` 再重建 nginx，重建後確認它在跑（`nginx_follows`）。測試不過時 nginx 維持舊的設定但仍重新載入一次（才連得到剛重建的 backend、frontend），腳本以失敗結束；重新載入或重建失敗也以失敗結束。

## 部署指令：`scripts/deploy-vps.sh`

下面 1–7 步都寫在 `scripts/deploy-vps.sh` 裡，部署一律用它，不再手動一步步做（在筆電、repo 內執行）：

- `scripts/deploy-vps.sh build <commit>`：上傳該 commit、在 VPS 建映像，**不動正式站**。映像標成 `onden-vps-<svc>:pre-<tree>-<commit>`，不碰 `latest`，
  所以可以**和測試同時跑**：測試一開始就對要驗收的疊合 commit 執行 build，測完合併後再 switch，不用等 build（約 2 分鐘）。
  build、switch、rollback 和還原共用一把鎖（`/srv/onden/deploy.lock`）：有一個在跑，其他的拒絕（結束碼 3），並印出是誰拿著。
  **建置期間也不能 rollback**；急著退版就先中斷建置，確認那邊沒有建置在跑了，再移除那個鎖資料夾。
- `scripts/deploy-vps.sh switch <commit>`：上鎖、備份、打回滾 tag、切換、`/health`、`X-Onden-Build`、migration 紀錄、Chromium 開機檢查，
  最後印出一列 deploy-log 草稿（PR 由 git 算出；migration 是這次切換前後資料庫 `schema_migrations` 的差，讀不到會寫「讀不到」；備註自己補）。找的是 **tree 相同**的映像：疊合 commit 建好的映像，
  合併後的 main commit 只要 tree 一樣就直接用（`X-Onden-Build` 會是疊合 commit，`current/REVISION` 是 main commit）。tree 不同時會叫你先 build。
- **瀏覽器版與桌面版跟著同一版**（擁有者 2026-11-12）：switch 的開機檢查通過後，會接著跑 `scripts/deploy-clients.sh <commit>`：
  在獨立的 checkout（`../Onden-clients-build`，不是你正在用的工作目錄）建瀏覽器版並上傳到 https://onden.o-andy.com
  （Cloudflare Worker `onden-trial`；先過發布前掃描，上傳後核對 `build.json` 是該 commit），再建桌面版 AppImage 放到 `~/Applications`
  （下次開啟生效）。這一步失敗**不會**讓正式站部署失敗：deploy-log 草稿會寫是瀏覽器版還是桌面版「沒有更新成功」，照它印的指令重跑即可
  （`scripts/deploy-clients.sh <commit> browser|desktop`；`scripts/deploy-clients.sh status` 看兩邊各在哪一版）。
  兩個建置都吃記憶體（約 3 GB、十來分鐘），跟完整測試一樣一次只跑一個；需要筆電已 `npx wrangler login`。
- `scripts/deploy-vps.sh deploy <commit>`：build 再 switch。
- 預設只換前端；加 `--backend` 前後端都建、都換（migration 在 backend 開機時套用）。
- **先印每夜演練的結果**（[peer-test-centre.md](peer-test-centre.md)「每夜演練」：每晚在 VPS 上用正式站最新的備份跑加入演練與還原演練）：
  `build`、`switch`、`deploy` 一開始都印最後一次有結果的那晚（`/srv/onden-peertest/reports/LAST`）、比它新的嘗試（跳過、中止）、
  它跑的程式落後 `origin/sync/next` 幾個 commit，超過一天就提醒。**`switch`／`deploy --backend` 在三個條件都成立時停下**（只換前端不擋）：
  最後一晚是 FAIL（腳本在資料裡找到問題；演練本身壞掉是 ERROR，不寫進 `LAST`、不擋）、那晚在 3 天內（`NIGHTLY_GATE_DAYS`）、
  要部署的 commit 含有那晚跑的程式（`merge-base --is-ancestor`）。那兩個演練跑的就是後端的 migration 與加入流程。
  三者有一個不成立（太舊、程式不在這個 commit 裡、這份 checkout 沒有那個 commit）就大聲印出、照常部署。看報告：`scripts/peer-test-centre.sh report`。
  確定要照樣部署（這次的 commit 正是修它的、或失敗的部分不在這次部署裡）：`ONDEN_IGNORE_NIGHTLY=1 scripts/deploy-vps.sh switch … --backend`，
  並在 deploy-log 那一列寫原因。修好之後可以先跑 `scripts/peer-test-centre.sh nightly-code <commit>` 再 `scripts/peer-test-centre.sh nightly`，拿到一晚 PASS 再部署。
- 每夜演練執行中（測試中心的鎖寫著 `nightly`）時 `deploy-vps.sh build` 拒絕（結束碼 3），和測試中心的建置一樣（演練約 4 分鐘）；鎖上記的行程已經不在（主機重開後留下的）就照常建。急著建：`ONDEN_STOP_NIGHTLY=1 scripts/deploy-vps.sh build …` 先停掉演練（它的 systemd 單元與行程，再跑 `nightly.sh cleanup`），等鎖放掉才建。演練自己看到正式站部署（`deploy.lock`）或建置也會停下。
- `scripts/deploy-vps.sh rollback before-<sha> [--backend]`（只換回映像，不動資料庫；做法見下面「回滾」）、
  `scripts/deploy-vps.sh check <commit|before-<sha>>`（伺服器有沒有回應、回應的是不是那一版）、`scripts/deploy-vps.sh status`（正式版本、鎖、磁碟、各 tag）。
  switch、rollback、check 用同一個檢查：`/health` 有回應，而且 nginx 送出的 `X-Onden-Build` 是要的那一版；不是就以非零結束並說伺服器沒起來或版本不對。同一個檢查也要 App 頁面回 200，並帶那一版 nginx.conf 會加的 `Content-Security-Policy`（或只回報的那個）標頭；沒有就代表 nginx 用的不是那一版的設定。比政策還舊的版本不要求。
- 回滾映像由腳本自己清（同一條規則，數量不同）：**建置前**每個服務只留「和目前執行中不同」的最新 1 個（業主 2026-11-17：「只留最新一組」——建置最多要用掉 12% 的磁碟，原本每次部署都要先問他刪哪一組）；**switch 成功後**留最新 2 個（業主 2026-11-15；剛做出來的那一個加上建置前留下的那一個），其餘取消 tag；沒切換過的 `pre-*` 也一併清掉。所以平常主機上是兩組，建置當下是一組。
- 開機檢查用 `packages/frontend/e2e` 的 playwright；沒裝時依序找 `PLAYWRIGHT_LIB`、`/opt/node-tools`、`git worktree list` 裡其他 worktree 裝好的那份，都沒有才停。

小改動（只動前端少數檔案、沒有改共用元件）可以先跑 `scripts/fast-lane.sh` 就部署：前端 tsc、eslint、有 import 到改動檔案的測試
（`vitest --changed`），加上 markdown 套件的跨套件守門。完整套件留到下一批一起跑，deploy-log 註明「快速通道」。
改到後端、migration、共用元件（Modal、Popover、編輯器核心、同步）或在模組間搬 export 的，不能走快速通道。

不論走哪一條，合併前先過 `scripts/guard-lane.sh`（各套件的守門、markdown 與 site 測試；見 [testing.md](testing.md)）。

## 部署步驟（腳本內做的事）

1. 部署前確認沒有其他 session 正在部署，且 `current/REVISION` 是你以為的版本。
2. **換掉 `latest` 之前**把執行中映像打回滾 tag：`docker tag onden-vps-<svc>:latest onden-vps-<svc>:before-<sha>`
   （2026-10-14 一次 build 先換掉 `latest`，回滾映像沒做成；現在 build 只寫 `pre-*` tag，回滾 tag 在 switch 時打）。
3. 傳 release：`git archive <sha> | ssh … 解到 /srv/onden/releases/<sha>`，寫入 `REVISION`。
4. 在 VPS 執行 `backup-vps.sh`（版本化來源 `scripts/backup-vps.sh`）：短暫停 backend，做 `pg_dump -Fc` 與 content tar，產生 `SHA256SUMS` 並驗證，再以 `start` 恢復同一個 backend 容器（不重建，`ONDEN_BUILD_ID` 不會被清掉）。
   結果在 `/srv/onden/backups/manual-<UTC 時間戳>/`（模式 700）。
5. build 要換的服務（紀錄存 `backups/build-<sha>.log`），檢查 `check-app-css` 通過、`localDbWorker-*.js` 大小在預算內
   （目前預算 114,000 B，見 `packages/frontend/scripts/check-worker-bundle.mjs`；worker 不得打包 micromark／mdast／unified 等，`workerImports.test.ts` 守門）。
6. **`ONDEN_BUILD_ID=$(cat REVISION)` 要同時給 backend 與 frontend**（`compose.yaml` 兩邊都讀它）：backend 以 `X-Onden-Build` 回報，
   與頁面的 build 不同就顯示「有新版，重新載入」。只重啟一邊時另一邊的 id 會不同，開著的頁面會被提示一次。
   切換：`up -d --no-build --no-deps backend frontend`（只改前端就只列 frontend）；再把 `current` 指向新 release。
   migration 由 backend 開機時套用，紀錄有 `[migrate] applied NNN_…`。
7. 驗證（一定要用真的瀏覽器）：`/health` 回 `{"ok":true}`；首頁、`/api/site` 200；未登入 `/api/bootstrap` 401；backend 紀錄無 error；
   用 Chromium 開正式首頁沒有錯誤，並實際 `new Worker(...)` 載入 worker。只看 HTTP 狀態碼曾讓壞掉的前端（worker 載入失敗、App 一直轉圈）上線。
8. 在 deploy-log.md（未隨公開庫附上） 加一列（版本、PR、migration、回滾 tag、備份名、一句備註）。
9. 舊版前端會繼續連新版後端（開著的分頁、離線佇列裡舊版程式記下的寫入）。部署前一個 PR 就先執行
   `npm run capture:client-writes -- <要部署的 commit>`，把新版目錄提交，並刪掉已無人使用的最舊一版；
   `clientWritesReplay` 與 `clientReadsDecode` 兩個整合測試會用留存的每一版對照目前後端（見 [testing.md](testing.md)）。

## 靜態輸出（zip 下載、GitHub Pages、線上搜尋）：做一次、存起來、重複用

- 內容只在發布時變，所以靜態輸出**不在每次下載／推送時重爬**：發布完成、或下架／取消下架改變「最新快照扣掉下架」時，outbox 的 `site_bundle`
  工作（與 `pages_push` 一起排入、不擋發布回應、失敗會重試）向前端 SSR 伺服器逐頁取 HTML（`SITE_SSR_URL`，`compose.yaml` 預設 `http://frontend`，
  即前端服務的 `PORT: 80`；本機開發預設 `http://localhost:4321`；要填不會轉址的位址，回轉址會當成失敗），建好 Pagefind 搜尋索引，再整份存到**內容磁碟區**的 `content/site-bundles/<key>/`
  （沿用 `content_data`，沒有新磁碟區）。先寫進 `.tmp-*` 再整個改名，讀的人只會看到完整的一份；只留最新 2 份，其餘與放棄的暫存資料夾自動刪除。
- `<key>` ＝ hash（格式版本、`ONDEN_BUILD_ID`、快照 id、**已扣掉下架的網站內容**）。所以下架一定換 key，舊輸出不會被當成現在的網站；
  **部署新前端後 `ONDEN_BUILD_ID` 變了，第一次下載 zip 會重建一次**（約一輪爬頁時間，之後重用）。沒傳 `ONDEN_BUILD_ID` 時，部署後的輸出要等下次發布才會換成新樣式，所以部署照既有步驟傳它。
- `GET /api/export-static` 把存好的資料夾打成 zip；缺或過期時當場建（首次、或請求比排程工作早到；同時多個請求共用一次建置）。前端沒起來時 zip 回 502 `static_site_unavailable`，
  `site_bundle`／`pages_push` 由 outbox 重試並在紀錄寫明「check SITE_SSR_URL」。Pages 推送讀同一份，再換上 Pages 網址（不再爬第二次）。
- `content/site-bundles` 是快取：刪掉只會讓下次重建，所以 `docker/backup/run.sh` 的內容備份排除它。
- 線上 `/site` 搜尋讀同一份索引：前端 `/site/search.idx/*` 轉給 backend `GET /api/site/search.idx/*`（和 `/api/site` 一樣公開，網站一律公開、沒有存取閘門）。
  目前網站還沒有對應的存好輸出時回 503 並在背景開始建，頁面的搜尋框在索引可讀之前保持隱藏。**發布或下架後到新輸出建好之前，線上搜尋框暫時隱藏**（絕不用舊索引回答）。
- backend 與 frontend 的 `APP_URL` 要相同：頁面的 canonical、sitemap、feed 用 frontend 的 `APP_URL`，推送 Pages 時再換成 Pages 網址。
- 搜尋索引由 npm 套件 `pagefind`（backend 依賴）的 Node API 產生，它呼叫 `@pagefind/<平台>` 內的靜態連結（musl）二進位檔；glibc 的 runtime 映像（bookworm-slim）
  與 alpine 都能直接跑，Dockerfile 不需另外安裝。lockfile 已含 linux-x64／arm64 等所有平台項目；ARM 主機一樣可用。
- 部署後驗證：下載 zip，確認有 `site/index.html`、`_astro/*.css`、`404.html`、`site/search.idx/pagefind.js`，且 HTML 內沒有 `href="/site/` 或 `/_astro/`；
  從靜態主機（不是 `file://`）開啟並搜尋一個詞。
- 圖表（mermaid）腳本與 `_astro` 的字型、樣式由前端建置產出；zip 內只含實際被頁面引用的檔案。
- **內建的 Pages 推送擁有自己的分支**（`GITHUB_PAGES_BRANCH`，預設 `gh-pages`）：每次推送讓分支剛好是現在的網站，單一個沒有 parent 的 commit，
  被下架頁面的圖片一併刪除，分支歷史不留舊內容；手動加進該分支的檔案會在下次推送被移除。GitHub 仍可能暫時以舊 commit id 回應、既有 fork／clone 保留已取得的內容，這在 Onden 管不到。
  自訂網域的 `CNAME` 是唯一取自即時設定的檔案（綁定主機，不算內容）。網站一律公開，沒有「不推送」的受限模式。
- 沒有別的網站建置物：舊的網站殼（`dist-published`、`build:published`、`published_bundle` 磁碟區、`deploy-site.yml` 與分享連結）隨 P5 刪除，
  `compose.yaml`、Dockerfile、備份腳本都不再提到它們。

## 部署後檢查：線上巡檢（2026-11-23）

合併前的 CI 看不到「上線之後」的樣子（2026-11-23 擁有者自己用才發現本機版登出卡死、開機先閃英文、部署後第一次打開一直轉圈）。
`packages/frontend/e2e/probe/prod-probe.mjs` 就是看上線後的站：

- 本機版網站（`https://onden.o-andy.com`，資料只在瀏覽器）：Chromium 與 WebKit 各開一次**全新的瀏覽器設定檔**（繁體中文）。檢查：90 秒內開好（不卡在轉圈或「正在確認工作區資料」）、
  開機過程每個畫面都沒有英文字串、新增筆記打字重新整理後還在、本機版選單沒有「登出」、沒有未處理的例外與 console 錯誤。失敗留下截圖與頁面文字。
- 伺服器正式站：用專用巡檢帳號（一般成員）登入 → 新增標題帶日期的筆記 → 確認落在自己的個人空間、重新整理還在 → 永久刪除（刪除前確認範圍只有這一篇，否則不刪）。
  只動它自己建的那一篇：建立前先查出巡檢帳號自己的個人空間並在請求裡指定，沒有個人空間就**什麼都不建**，印「略過：巡檢帳號沒有個人空間」（報告看得到，不算通過也不算失敗；要補建個人空間才會真的巡檢）。App 開機時會用巡檢帳號寫一些帳號層級的資料（裝置、偏好），這是正常的。**密鑰 `ONDEN_PROBE_URL`／`ONDEN_PROBE_EMAIL`／`ONDEN_PROBE_PASSWORD` 沒設就印「略過：巡檢帳號未設定」**，報告看得到，不失敗也不假裝通過。
- 每天自動跑（`ci.yml` 的 `scheduled-probe`，結果進 scheduled-report）。**部署後手動跑**：`cd packages/frontend && npm run probe:prod`
  （`-- --only local` 只跑本機版、`-- --engines chromium` 只跑一種引擎、`-- --out <資料夾>` 指定失敗證據放哪；伺服器段要先在 shell 設那三個環境變數）。
- 已知會紅、正在別的 PR 修的項目在 `packages/frontend/e2e/probe-known-baseline.json`（只准減少）：不讓巡檢失敗，但報告一定列出；修正上線、巡檢看到通過，就把那一行刪掉。伺服器段失敗時不留頁面文字（登入後的畫面可能有別人的筆記標題），只記狀態。主控台錯誤也是這樣管：每一種錯誤各自一項（名稱是 `local.<瀏覽器>.console-error <來源路徑>`），新的錯誤就是新紅，已知的列在清單裡。例外只有一種，不登記：巡檢自己重新整理時，打斷了正在下載的檔，主控台說「這個網址拿不到」（WebKit 的寫法），而且那個網址當下還在下載或是舊頁面在新頁面到之前才要的；其他網址與其他訊息照樣紅。
- 腳本自己的判斷由 `npm run probe:prod:selftest` 驗（英文閃過會被抓到、密鑰不存在就略過、已知紅與新紅分開）。

## 回滾

- 只回滾前端或後端：把 `before-<sha>` 重新標成 `latest`（壞掉的映像改名留存，如 `broken-<sha>`），`up -d --no-build --no-deps <svc>`。
  前後端版本不一致期間要在紀錄註明受影響的功能。
- **同步協定加版（`CLIENT_PROTOCOL` 變大）之後退版的後果**：只退**前端**時，每台裝置的本機副本（`local_copy_protocol` 較新）會被舊前端拒絕開啟，
  頁面改用伺服器資料並顯示「重新載入」，重新載入沒有用，直到再升版；副本本身不會被改動，升版後原樣可用。只退**後端**時（協定必須相同才同步，後端回報的協定和前端不同），
  前端會停止送出寫入與同步並顯示「伺服器需要更新」，佇列保留。退前端前先確認加版的 PR，必要時前後端一起退，並在 deploy-log 註明。
- **新版帶了 migration 時，舊版 backend 一律拒絕啟動**（資料庫裡有它沒有檔案的 migration），不管那些 migration 做了什麼。能走通的順序只有一種：
  1. `scripts/deploy-vps.sh rollback before-<sha> --backend`：先把映像換回舊版。舊 backend 起不來是預期的，指令以非零結束，並印出下面兩步（含要用哪一份備份）。
  2. 照它印的那一行，在 VPS 上還原部署前的備份：`restore-vps.sh <root>/backups/manual-<時間> --yes --with-content`。
     它挑「舊版開得起來的最新一份」；`backup.sh` 只留 24 小時，一份都沒有時腳本會說，並印出不還原、直接回到新版的指令。
     更舊的複本可能在 `<root>/backups/scheduled`（`onden-<時間>.sql.gz`，用 `scripts/restore.sh`）或別台電腦上。
  3. `scripts/deploy-vps.sh check before-<sha>`。

  只有三件事都成立才會印還原那一步：舊版 backend 沒有回應 `/health`、容器跑的確實是這次換回去的舊映像、資料庫讀得到且比舊版的發布目錄新。
  **照著還原之前先想有沒有更近的版本**：如果先只退過前端，之後部署 backend 失敗，`before-<sha>` 標的可能是更早的 backend；
  剛才還好好的那一版重新部署就行（`scripts/deploy-vps.sh deploy <commit> --backend`），不必還原。
  另一個邊角：發布目錄的 migration 可能和同名映像的不同（只部署前端時映像沒換），腳本是看發布目錄挑備份的。

  順序反過來（先還原、再換映像）不行：`restore-vps.sh` 最後啟動的還是新版 backend，它開機又把 migration 套回剛還原的資料庫。
  沒有腳本會自己還原或覆寫資料庫；還原要由人打指令並帶 `--yes`。
- **還原之後，已加入的裝置全部停止同步**，要到每一台上處理。還原之後寫在那台、比伺服器新的字只在那台上，**不會自己回到伺服器**。
  - 桌面版（設定裡「我的裝置」那一區）會說伺服器從備份還原過，給兩個鍵：
    「這台重新加入（建議）」：先把那台整份另存成一份備份，清空後重新配對；之後列出和伺服器不同的筆記，一則一則決定要不要「放回這一份」。
    「用這台重建伺服器…」：只在伺服器的備份壞掉或太舊時用；要一台全新的伺服器，伺服器上的版本歷史、圖片與附件都會沒有。
  - 用瀏覽器版加入的（含手機、平板）：畫面上沒有這兩個鍵。先把那台的筆記匯出留底，再清掉那台的資料、重新加入；比伺服器新的字要自己放回去。
- **升級期間不要讓兩個 backend 同時開著**（同一個資料庫）：舊版還在存檔時跑新版的 migration（例如 322）可能互鎖，新版那次開機失敗，要停掉舊版再啟動一次。
  `deploy-vps.sh switch` 與 `upgrade.sh` 本來就是換掉同一個容器；手動操作時先 `stop backend`。
- 會刪資料的 migration（例：110 刪除 Excalidraw 匯入原檔）部署前須有使用者明確同意，
  並用 `KEEP.txt` 標記該備份、清理時不可刪。需要還原資料時用部署前備份；回滾映像若被 `docker builder prune` 清掉，從 release 目錄重建。
- 備份還原演練見下一節「還原演練」；`scripts/restore.sh`、`scripts/backup.sh` 是通用版本。
  備份不含 `.env` 密鑰，重建主機時另行保管。

## 還原：還原後的資料庫換一個新的節點編號

每個伺服器有一個節點編號（`sync_node`），它寫下的每一筆修改都記著「哪個編號、第幾號」。備份裡帶著當時的編號與號碼；
伺服器在備份之後又往下編了號，所以還原後如果沿用舊編號，接下來的修改會用到**已經發出去過、內容不同**的號碼。
因此 `scripts/restore.sh` 載入備份之後、任何寫入之前（包括開機時的 migration），會讓資料庫換一個新編號
（`scripts/lib/renewNodeId.sh` → `scripts/lib/renewNodeId.sql` → migration 213 的 `sync_renew_node_id()`）。
不變條件：**任何一次還原結束時，節點編號一定是新的、舊編號記成這台以前的編號；做不到就拒絕、什麼都不動**，不會以結束碼 0 留著舊編號。

- 新編號從第 1 號開始編；**已經存著的東西一筆都不改**：備份之前的修改仍記在舊編號名下。
- 舊編號改記成「這台握有的另一個來源，握到第 N 號」（`sync_origins`，`vouched_by = 'self-restore'`）。
- 時鐘不會比資料庫裡任何一筆修改記的時間早。
- 換號之後仍能給新裝置快照：快照把舊編號當成這台自己的（`former`），新裝置加入後同時記著新、舊兩個編號（舊的記成「這台伺服器帶來的來源」），之後雙向的修改包照常收（migration 214；測試 `nodeRenewal.integration.test.ts`「gives a new device its snapshot」）。
  舊編號是來源自己報的，所以加入時會核對：每個編號都要是節點編號的格式、最多 32 個、每一頁都相同，而且送來的舊編號標記不能超過它報的號碼；不合就整個拒收（`join_bad_former`、`join_wrong_former`、`join_stamp_beyond_former`）。
  資料形狀升到 3，所以**版本 2 與版本 3 的節點之間**快照與修改包一律拒收（`join_data_shape`／`bundle_data_shape`），要兩邊都升級。

- 被蓋掉的資料庫原本若是**另一個**編號（備份之後它又被還原、換過號），那個編號也記成這台以前的編號，握到 0（備份裡沒有它的修改，別台握有的可以送回來）。

怎麼做到（`scripts/restore.sh`；收 `backup.sh` 的 `onden-<時間>.sql.gz`、`pg_dump -Fc` 的 `database.dump`、`backup-vps.sh` 的 `manual-<時間>/` 資料夾）：
1. **先把整份備份讀一遍、驗過，才動任何東西**：解得開（gzip 的 CRC、`-Fc` 由 `pg_restore` 整份讀過）、結尾有 `pg_dump` 最後那一行「dump complete」；資料夾附的 `SHA256SUMS` 要相符。
   壞掉、被截斷（包括剛好斷在一行或一個語句的邊界）都在這一步拒絕，資料庫沒動。
2. **載入到一個新的資料庫** `<名稱>_restoring`，換號也在那裡做（換號的列只在整份備份進去之後才出現；備份的來源中途失敗，就沒有那一列，新資料庫丟掉）。
   不在正在用的資料庫上清 schema：正在用的那一份（含 pgroonga 的索引）從頭到尾沒被碰過，也不需要一個拿著上千把鎖的大交易。
3. **兩者都成功才對調名字**（對調前先在新資料庫跑 `ANALYZE`：剛載入的資料庫沒有統計，歷史的活動圖會在頭幾分鐘回 500），一個交易：還原好的拿到原來的名字，被換下來的改名 `<名稱>_before_restore_<UTC 時間>` 留著，就是還原前的安全複本（`restore.sh` 會印出刪掉它的指令；要不要刪由人決定）。
   所以還原期間需要的空間約等於資料庫的大小，再加上載入時 WAL 的成長（最多到伺服器的 `max_wal_size`，預設 1 GB，檢查點會回收）：compose 模式先看 postgres 容器的磁碟，
   需要「較大的那份 × 1.1 ＋ min(那份, 1 GB)」，不夠就拒絕（`--no-space-check` 跳過）；`DATABASE_URL` 模式看不到伺服器的磁碟，只印提醒。
   開始時列出之前的還原留下的 `<名稱>_before_restore_*` 與大小：每份都是一整個資料庫，**沒有人會自動刪**；確認不需要了就 `DROP DATABASE "<名稱>";`。
   被換下來的資料庫**一個工作區都沒有**時不留複本：裡面沒有可以退回去的東西，對調之後就刪掉並說一聲。
   全新 compose 的 postgres **不屬於這一種**：它開機載入的 `schema.sql` 就建了一個工作區，所以一樣會留一份 `<名稱>_before_restore_<時間>`，確認後自己刪。
4. 任何失敗、被拒、中途被中斷（`Ctrl-C`、`kill`）：正在用的資料庫完全是還原前的樣子。最壞只留下一個 `<名稱>_restoring`，下一次執行會先把它丟掉。
   對調名字需要沒有人連著那個資料庫：先停後端；還有連線（只算人或程式的連線，`backend_type = 'client backend'`，不算 autovacuum 這類伺服器自己的工作）就拒絕，並列出是哪個程式。
   對調送出之後才被中斷時，腳本會問資料庫實際是哪一個，照實說「已經還原完成」或「維持原樣」；問不到就說怎麼自己確認（第 2 輪審查 A1）。
   載入完成、對調還沒送出時被中斷：說「維持原樣」並丟掉 `<名稱>_restoring`（2026-11-22 筆電演練找到：這一格以前在 `set -e` 下一聲不吭地以 1 結束）。
   對調本身失敗（有人在這期間連上）：丟掉 `<名稱>_restoring`、說資料庫維持原樣；再跑一次會重新載入整份備份。
5. **同一個資料庫一次只有一個還原**：這台機器上的鎖（`$TMPDIR/onden-restore-<目標的雜湊>.lock`，記著行程編號）；第二個直接拒絕、什麼都不問伺服器。
   持有鎖的行程已經不在（`kill -9`）時，下一次接手。
6. **含 Apache AGE 的舊備份**（2026-10-31 之前）：`scripts/lib/strip-age.sed` 是唯一的一份規則，`restore.sh` 與 `restore-drill.sh` 共用。
   `-Fc` 先過濾 `pg_restore -l` 的目錄、再用 `-L` 只還原其餘項目（`ag_catalog` 裡的每一項，包括 AGE 設定表的 `TABLE DATA`，以及 `age` 的 extension 與註解）；
   純 SQL 逐行刪掉同樣的項目，包括 `COPY ag_catalog.… FROM stdin;` 到 `\.` 的資料區塊。AGE 的圖（另外的 schema）不在這份規則裡：Onden 從沒建過圖（見「移除 Apache AGE」）。

- 備份來自 migration 213 之前的版本（沒有 `sync_renew_node_id()`）：`renewNodeId.sql` 帶著 migration 自己的定義（`scripts/lib/renewNodeIdSql.mjs` 從 migrations 逐字取最後一份，守門測試核對；它只認得 `CREATE OR REPLACE FUNCTION fn(` 加 `$$` 的寫法，遇到別的寫法或 `DROP FUNCTION` 直接失敗，不會悄悄漏掉），
  只在資料庫缺少時裝上再換號；已經有的不覆蓋（主機上的 checkout 比備份舊時，不會換成較舊的定義）。之後開機的 migration 以 `CREATE OR REPLACE` 定義同樣的函式。
- **拒絕**（結束碼 1，資料庫不動）：備份來自 migration 190–205 的版本（2026-11-12～16：有編號、卻沒有 `sync_origins` 可以記舊編號）；或備份沒有編號（190 之前）、被蓋掉的資料庫卻有。
  備份沒有編號、目標是空資料庫時照常完成（從沒編過號，第一次寫入才取得編號）。
- **被拒時的出路**：`--keep-node-id`。照樣還原、**保留**資料庫手上的編號，大聲印出後果：這台之後可能編出伺服器已經發過的號碼，**在每台和它交換過的裝置重新加入之前，不能和它們交換**；
  資料庫記下這件事（`sync_restore_kept_node_id`：何時、保留的編號、被蓋掉的編號、原因），交換的那一批要在這張表有列時拒絕（合併核心 README「接上傳輸前必須完成」）。
  換得了號的備份帶這個旗標照樣換號（它只是被拒時的出路）。

看到什麼：還原成功時多一行 `[restore] the restored database is a new node: id <舊> -> <新> …`，以及安全複本的名字；拒絕時 `ERROR: restore refused, nothing was changed: <原因>` 與 `--keep-node-id` 的用法。
沒有腳本經手的還原（磁碟快照、自己跑的 `pg_restore`）之後跑 `bash scripts/lib/renewNodeId.sh …`：結束碼 0 換好、3 資料庫沒有編號（不用換）、4 換不了（原因在 stderr，資料庫沒動）、1 psql 失敗（沒動）。

- 後端開機**從不**換編號（守門：`packages/backend/src/test/guards/restoreRenewsNodeId.guard.test.ts`）：只有還原指令知道資料庫被還原過。
- `scripts/upgrade.sh rollback` 經過 `restore.sh`，所以自動涵蓋。舊版映像用一次性的環境變數下載，`.env` **在還原前一刻**才切到舊版本；
  還原（對調名字）完成之前，失敗、被拒或被中斷（`Ctrl-C`）都會把 `.env` 切回原本的版本、重新啟動服務；完成之後中斷，版本留在舊版（資料已是舊版的）。
  腳本靠 `onden_before_restore_<這次的時間>` 在不在判斷還原是否完成（守門：`restoreRenewsNodeId.guard.test.ts`「scripts/upgrade.sh rollback」；`scripts/upgrade-selftest.sh` 含 `Ctrl-C` 的情形）。
- 桌面版的還原（選單手動還原、升級失敗退回、補完中斷的更新、使用者自己把資料夾放回去）同一份 SQL，見 [桌面版說明](../desktop/README.md)「還原之後的節點編號」。
- `scripts/deploy-vps.sh rollback` **不是還原**：它只把映像標籤換回 `before-<sha>`，資料庫不動，所以編號不換也不該換。
  需要把 VPS 的資料庫倒回部署前備份時（順序見「回滾」），在 VPS 上跑 `scripts/restore-vps.sh /srv/onden/backups/manual-<時間> --yes [--with-content]`：拿 `deploy.lock`（與 `deploy-vps.sh` 同一把）、停後端、
  用這台的 compose（`-p onden-vps`、`shared/.env`、`current/compose.yaml`）跑同一個 `restore.sh`、再啟動後端。
  `--with-content` 在後端停著時把上傳檔換成備份裡的（先清空 `onden-vps_content_data` 再解 `content.tar`，先核對 `SHA256SUMS`）；不帶它，資料庫是備份的、檔案是現在的
  （備份之後上傳的還在、備份之後刪掉的不見了），腳本會說明。不要在後端跑著時手動解 `content.tar`。
  整機或磁碟快照回滾沒有腳本可掛：啟動後端之前自己跑 `bash scripts/lib/renewNodeId.sh <連到那個資料庫的 psql 指令>`。
- `DATABASE_URL` 模式用主機的 `psql`／`pg_restore`：PG 18 的 `pg_dump` 會在備份裡寫 `\restrict`，主機的 psql 早於 17.6 時讀不懂，還原會在驗證或載入時失敗（資料庫不動）；裝同一個大版本的用戶端，或改用 compose 模式（容器裡的工具與伺服器同版）。
- 這些腳本只讀未加密的備份檔：把備份加密後存到異地（例如用 age）的，還原前先解開成原本的 `onden-<時間>.sql.gz`、`database.dump` 與 `SHA256SUMS`。

## 還原演練

備份從沒被證明能還原，migration 也只在空資料庫測過（migration 110 曾因此刪掉使用者標籤）。`scripts/restore-drill.sh`
在**自己的電腦**上把真備份還原到拋棄式資料庫、換新節點編號（與 `restore.sh` 同一步，見上一節）、跑 migration、核對資料不變。它不連任何遠端主機，只碰名稱以 `_drill`
結尾的本機資料庫，輸出只有數量、id 與雜湊，不印筆記內容。

何時跑：**每次含新 migration 的部署之前**（用要部署的 commit），以及**每週一次**（用最新的 `manual-*` 備份）。
每晚另有一次自動的（2026-12-14 起）：VPS 上的每夜演練用 `sync/next` 的程式、正式站最新的備份跑這支（加 `--bootstrap`）和 `scripts/join-dry-run.sh`，
資料不離開 VPS（[peer-test-centre.md](peer-test-centre.md)「每夜演練」）；它的結果在部署前印出，FAIL 時在上面「部署指令」寫的條件下擋 `--backend` 的部署。
它跑的是 `sync/next`，不是要部署的 commit：含新 migration 的部署之前，仍要用要部署的 commit 跑一次（`nightly-code <commit>` 再 `nightly`，或在筆電上跑）。
`ONDEN_DRILL_RUN_ARGS` 是加在拋棄式容器 `docker run` 上的參數（每夜演練用它設記憶體與 CPU 上限，並把容器接到 internal 網路；那時沒有發佈的埠，腳本改用 5432）；兩支腳本結束時連容器的匿名磁碟區一起刪（`rm -v`）。

1. 備份目錄是 `manual-<時間戳>/`（含 `database.dump`、`content.tar`、`SHA256SUMS`）。**正式站的備份不以看得懂的樣子離開 VPS**（擁有者 2026-12-14：正式資料不離開 VPS、不進公開 CI；2026-12-24 開了一個例外：加密後可以存到擁有者的電腦，見「備份的加密複本」）：
   對正式資料跑演練用 VPS 上的每夜演練（`scripts/peer-test-centre.sh nightly-code <commit>`、`scripts/peer-test-centre.sh nightly`）；在本機跑只用合成或測試資料的備份。
2. 需要 Docker 與已 `npm ci`：`scripts/restore-drill.sh <備份目錄> [--commit <要部署的 ref>] [--bootstrap]`。
   不給 `--commit` 就用目前 checkout 的 migration；`--bootstrap` 另外以擁有者讀一次 `buildBootstrap`（`/api/bootstrap` 背後的函式，非 HTTP 請求；它自己會補建個人空間等資料，所以在比對之後才跑）。
3. 沒有 Docker 才用：`--no-docker --database-url postgres://…@localhost/<名稱>_drill`（本機 PostgreSQL，版本須與產生備份的 `pg_dump` 相同，且要有 pgroonga、vector；舊備份裡的 age 項目會被略過）。

怎麼讀結果：每步印 ✓ 或 ✗，最後一行「通過」且結束碼 0 才算過；結束碼 1＝有違反條件，2＝用法或環境問題（`drillInvariants.ts` 沒寫出快照或比對結果也是 2，不會空跑還印「通過」）。

- ✗ **數量**（筆記、垃圾桶、標籤、連結、標籤套用、屬性、任務、白板、空間、成員）migration 前後不同；事件紀錄只能增加。
- ✗ **內文／標題雜湊改變**或**節點消失**：列出 id。migration 若真的要改寫，須在自己的 SQL 寫
  `-- drill: allows note-bodies`（或 `note-titles`、某項計數的名稱，見 `packages/backend/scripts/drillInvariants.ts`）；
  這時該項改列為「△ 已聲明」，不算失敗，但審查者要看清單。
- ✗ **結構**：父層不存在、筆記掛在標籤底下、標籤套用或連結指向不存在的列。訊息會註明是 migration 造成還是備份原本就有。
- ✗ **媒體**：現行筆記引用的檔案不在 `content.tar`（備份不完整）。
- ✗ **migration 失敗**：只印失敗的檔號、PostgreSQL 錯誤代碼與表／約束名稱。
- ✗ **節點編號**（`node_id_renewed`）：還原後沒有換成新編號、舊編號名下出現備份沒有的寫入（標記的「編號＋時鐘」不是備份裡舊編號的某一筆：
  還原後用舊編號寫的，不管寫在哪一列）、舊編號沒有變成「握有到第 N 號」的來源、或時鐘比備份裡的標記還早。成功時印「節點編號：已換新」。
  這一項不能用 `-- drill: allows` 聲明掉。唯一不算失敗的改動：備份裡舊編號的**同一筆寫入**（編號與時鐘都沒變）被這次的 migration 就地修補
  （例如 309 補上一筆寫入的作者；每個節點對自己那份做同樣的修補），列成「△ … 由這次的 migration 就地修補」並寫出是哪幾筆寫入（工作區:編號）；
  沒有套用任何 migration 時，這種改動也是 ✗。
  第 5b 步在 migration **之前**換號（`restore.sh` 的位置，213 之前的備份也是）；備份來自 migration 190–205 的版本時演練停下（`restore.sh` 不帶 `--keep-node-id` 會拒絕它）；
  備份沒有任何編號（190 之前）時印 △、不比對這一項。
- 失敗時暫存目錄保留（路徑會印出；內含計數、id 與雜湊，不含內容）供查詢，通過時自動刪除；容器一律刪除。

要加新檢查：在 `drillInvariants.ts` 的 `COUNTS`（數量）或 `STRUCTURE`（回傳違規 id 的查詢）加一列。
腳本本身的測試：`scripts/restore-drill-selftest.sh <本機 PostgreSQL 管理網址>`（合成資料，驗證「該過的會過、該擋的會擋」；
用 `--no-docker` 模式，合成 schema 去掉 pgroonga／vector，所以 Docker 容器本身與這些 extension 的還原不在它的涵蓋內）。

## 備份的加密複本：整台伺服器不見時用

擁有者 2026-12-24：「可以存到這台電腦」（問的是加密後的備份）。在那之前，每一份備份都只在伺服器自己的磁碟上。

- `scripts/pull-backup.sh`，在擁有者的電腦上跑：`setup <ssh 主機>` 一次，之後每 6 小時看一次有沒有新的每日備份（電腦關著就等開機後補）。留最新 7 份。
  伺服器不必裝東西，也不知道鑰匙；內容邊下載邊用 [age](https://age-encryption.org) 上鎖，看得懂的樣子不會寫到這台電腦的磁碟。每個檔和伺服器上的雜湊相同才留下。
- **鑰匙只在擁有者的密碼管理器**：`setup` 把它寫成 `~/.config/onden/backup-key.txt`，搬走後刪掉那個檔。鑰匙不見，複本就打不開。不要貼進對話、issue 或 PR。
- 檢查：`onden-pull-backup status`；`onden-pull-backup check <鑰匙檔>` 逐份打開、和伺服器當時的雜湊比對（只比對，不寫出內容）；鑰匙可以直接從密碼管理器接進來：`check <(指令)`。最新那一份每次都會核對有沒有壞，壞了就重抓；較舊的只有 `check` 會看。超過 3 天沒有新的一份，或一份都還沒有，電腦會跳通知。
- 還原：`age -d -i <鑰匙檔> onden-<時間>.sql.gz.age > onden-<時間>.sql.gz`（檔案那份同樣做），再交給 `scripts/restore.sh`。
- **複本不含 `.env`**（下面「`ONDEN_SECRET_KEY` 與備份分管」）：新主機要重新產生密碼，存著的 AI 金鑰要重新貼上。
- 裝在電腦上的是 `~/.local/bin/onden-pull-backup`，一份複製：改了腳本要再 `install -m 755 scripts/pull-backup.sh ~/.local/bin/onden-pull-backup`。自我測試：`scripts/pull-backup-selftest.sh`。
- 伺服器上的每日備份從留 1 份改成留 7 份（`shared/.env` 的 `BACKUP_KEEP=7`，2026-12-24）。

## 整台伺服器不見時：`scripts/rescue.sh`

照順序做，在擁有者的電腦、repo 裡。**先確認舊主機是關著的**（或服務停掉）：它回來時是另一台照常收寫入、送推播的伺服器，不要兩台一起開。

1. 準備一台新的、空的 Linux（4 GB 記憶體以上）：裝 Docker 與 compose 外掛（`curl -fsSL https://get.docker.com | sh`），讓你的帳號不用 sudo 就能用（`sudo usermod -aG docker <帳號>`，重新登入），
   `sudo install -d -o <帳號> /srv/onden`。在電腦上手動 `ssh <主機>` 一次，確認不用打密碼。
2. 從密碼管理器把備份鑰匙存成一個檔。
3. `git pull`，然後：`scripts/rescue.sh <主機> <鑰匙檔> [複本資料夾] [--url https://之後的網址]`。不給資料夾就用最新的一份。
4. **失敗了就照它說的修，再跑同一行。** 伺服器啟動之前失敗：下一次會重新放一次複本，所以那台還不能用。啟動之後（畫面會說）：之後再跑只啟動和檢查，不再放任何東西，換別的複本會被拒絕。
   「已啟動」的記號是 `/srv/onden/rescue.opened` 裡寫著複本的時間（先寫旁邊的 `.new` 再改名；空的檔當作沒有，`deploy-vps.sh install` 同樣判斷）。
   不是 `rescue.sh` 啟動的（手動 `docker compose up`、一般部署）沒有記號，所以有 backend 容器（不是一次性的 `run`）就拒絕放回；
   重新放附件前，附件資料夾原有的東西搬到 `/srv/onden/rescue-aside/<時間>/`，和 `restore.sh` 留下的 `onden_before_restore_*` 資料庫一起列在最後的清單。
5. 照最後印出的清單做完（網址、各裝置重新登入、AI 金鑰、行事曆、推播、`.env` 裡自己加過的設定），刪掉鑰匙檔。

它做什麼：動手前先確認鑰匙打得開、複本和伺服器當時的雜湊相同、要裝的版本不比備份舊（備份裡有哪些 migration，這份 checkout 都要有）、目標是空的且夠大；
再用 `deploy-vps.sh install` 裝好（`/srv/onden` 的版面和正式站一樣，`.env` 是新產生的密碼），用 `restore.sh` 放回資料庫、放回附件，比對筆記／事件／版本數與附件，打開一個附件比對內容。

- 看得懂的內容不寫到你電腦的磁碟。在新主機上，資料庫傾印檔會暫時寫成檔案（`restore.sh` 要讀兩次；只有 ssh 使用者讀得到；收檔案的那支伺服器端腳本結束時刪掉，失敗或斷線也一樣，只有那一刻主機斷電才會留到下一次跑）。
- **備份之後寫的東西沒有。** 哪台裝置上還看得到較新的內容，登入前先抄出來。
- 之後部署要把 `ONDEN_VPS_HOST`、`ONDEN_VPS_URL` 指到新主機。`deploy-vps.sh switch` 的部署前備份（`shared/backup.sh`）用 `sudo docker`，新主機要給免密碼 sudo。
- `deploy-vps.sh install` 只用在新主機（一定要給 `ONDEN_VPS_HOST`），不做公開庫比對與每夜演練的檢查。
- 自我測試：`scripts/rescue-selftest.sh`（兩台拋棄式的「主機」，合成資料，走完整條路）。

## 地圖的底圖（可選；功能「地圖」開了才用得到）

- 底圖是一個 PMTiles 檔（OpenStreetMap 資料，ODbL），**不進 git、沒有預設區域**：由擁有者決定要涵蓋哪裡。在伺服器上跑
  `scripts/maps/build-basemap.sh --bbox 西,南,東,北 --maxzoom N`；沒給範圍它就停下來並說明怎麼給。
  **各級縮放的大小取決於範圍，先用 `--dry-run` 量**（每多一級約四倍），不要抄別人的數字。
- 檔案放在內容 volume 的 `maps/basemap.pmtiles`（換映像也在），放別處就把完整路徑寫進 `shared/.env` 的 **`ONDEN_MAP_TILES`**
  （**容器內**的路徑：`compose.yaml` 沒有掛主機上的檔案，填主機路徑後端讀不到，要放在內容 volume 裡；後端 `modules/map/basemap.ts` 讀；範例在 `.env.example`）。沒有檔案不是錯誤：地圖頁只顯示清單與「怎麼加第一個地點」；
  有檔案時，頁面第一次開的位置取自檔案標頭的範圍。換檔後使用者重新整理就拿到新的（ETag 變了）。
- 部署這個設定只有擁有者或 note-8e 做；代理人不放檔、不改正式機的 `.env`。

## 清理與磁碟

- 回滾映像保留最近 2 次（建置當下 1 次）、release 保留上傳時間（`REVISION` 寫入的時間）最新的 3 個（只建置、沒 switch 過的也算；中斷上傳留下的 `<sha>.part` 與放了 `KEEP.txt` 的不占這 3 個名額），switch 後由腳本自己清（`keep_releases`；目前這份、本專案任何容器掛載檔案的〔nginx 設定、postgres 的 schema.sql、backup 的 run.sh〕、`before-*` 回滾映像對應的、資料夾裡放了 `KEEP.txt` 的都留著；其中任何一項查不到就整個不刪；要刪哪些會先全部列出來再刪）。有 `KEEP.txt` 的備份不刪。
- **還原留下的資料庫複本**（`onden_before_restore_<時間>`，`restore.sh`／`restore-vps.sh` 每還原一次多一份，大小約一整個資料庫）也佔這顆磁碟，而且不會被自動清：
  確認還原沒問題後 `sudo docker compose -p onden-vps … exec postgres psql -U onden -d postgres -c 'DROP DATABASE "onden_before_restore_<時間>";'`。下一次還原開始時會列出還在的複本與大小。
  `deploy-vps.sh` 因空間不足拒絕建置時（結束碼 4，最後一行 `NOTHING DEPLOYED`），會列出 `before-*` 映像標籤與這些複本。
- 每次部署約多 2.7 GB 建置快取；`deploy-vps.sh switch` 做完會自動清掉（業主 2026-11-14 同意；只清建置快取，不動映像、回滾點與 release 目錄），
  用的是 `docker builder prune -af`：少了 `-a` 會跳過算成「和映像共用」的層（2026-12-30：23 GB 只清得掉 45 MB；加上後空出約 20 GB）。
  下一次建置因此從頭來、會慢一些。`deploy-vps.sh build` 在檢查剩餘空間之前也先清一次建置快取，免得可回收的快取把部署擋下
  （清的範圍與上面同一項同意相同，只是提早；正常情況快取在上次切換後已清過，這次多半沒東西可清）。
  `docker builder prune` 可能刪掉執行中映像的內容，所以兩次清理之後腳本都會逐一確認執行中映像與回滾映像都還建得出容器，
  壞了會印 `IMAGE DAMAGED AFTER PRUNE`：建置前那次發現就停下、不建置；切換後那次只印出來，不復原這次部署。
  建置要剩 8 GB 以上才會開始（一次建置途中會用掉 6 GB 以上；2026-12-25 用「不到 90%」判斷時放行過一次，把硬碟寫滿）。
  建置失敗會自己移除這次建出來的映像與快取。

## 連線與登入診斷（原 AGENTS.md「驗證與完成條件」）

- 部署連線被拒絕時，先查主機服務與監聽埠。Compose 的容器 restart policy 不會啟動 Docker daemon；
  分別驗證主機開機啟動、容器健康及正式 HTTP 回應。恢復現存服務不應重建缺少原設定的部署，
  也不能以清除本機資料或放寬登入來源修復停機。實例見 [localhost 服務恢復](../archive/localhost-service-recovery-2026-09-16.md)。
- 驗證登入須分清電腦 localhost 的手機 viewport 與實體手機的區網／公開網址；後者有不同 origin。
  `INVALID_ORIGIN` 不能靠停用來源檢查或反射任意 Host 解決，維護部署的精確允許清單。
  工作區建置與隔離服務通過不等於 Docker 已更新，回報時核對實際提供的前端版本與部署是否已套用。
  本次來源拒絕及部署權限限制見 [手機登入診斷](../archive/mobile-login-origin-2026-09-15.md)。

## 伺服器記錄

- 後端寫到標準輸出（`docker compose logs backend`），每筆一行：`UTC 時間 [標籤] 訊息 key=value`（`LOG_FORMAT=json` 改成一行一個 JSON）。
  每個請求一行 `[http]`（方法、路徑、狀態碼、耗時、`ip`、`actor`／`token_id`／`session_id`）；被拒的（401、403、429）是警告。
  帳號建立、登入、登入狀態結束是 `[auth]`；登入失敗看 `[http] POST /api/auth/…` 的警告。對外連線失敗是 `[outbound]`／`[outbox]`，只寫代碼不寫網址。
- nginx 的存取記錄用 `$onden_client_ip`（經附的 Caddy 時是瀏覽器的位址），不寫查詢字串。
- 時間一律 UTC 或帶時差；各容器用同一台主機的時鐘，主機要開校時（`timedatectl` 看到 `System clock synchronized: yes`）。
- 記錄裡不放密碼、權杖、筆記內容、email（記錄器會遮掉 email 與權杖；新的記錄行不要自己帶使用者輸入的文字）。

## `ONDEN_SECRET_KEY` 與備份分管（API 跑法）

使用者的 Anthropic API 金鑰存在資料庫 `ai_credentials`，只存 AES-256-GCM 密文；解密用的 `ONDEN_SECRET_KEY`（32 位元組，64 個十六進位字元或 base64）
只來自部署環境（`/srv/onden/shared/.env`），**不在資料庫、不在設定畫面**。沒設這個變數，API 跑法整個不出現（不是灰掉）。

- 產生：`openssl rand -hex 32`。**遺失它，已存的金鑰全部讀不出來**（要使用者重新貼上），所以另外保管一份。
- **資料庫備份（`pg_dump`、`backups/`、GitHub 備份）含密文，不含 `ONDEN_SECRET_KEY`**；兩者必須分開保管：備份放在一處，金鑰放在另一處（密碼管理員）。
  不要把 `.env` 放進備份檔或內容 tar。
- 換金鑰（輪替）目前沒有工具：做法是設新 `ONDEN_SECRET_KEY` 後，請使用者在「空間與成員 › API 金鑰」撤銷舊的並重新貼上；外部行事曆的訂閱網址也用同一把加密，同樣要重新貼上。
- 測試用的 `ONDEN_ANTHROPIC_BASE_URL` 只給測試指向假伺服器；**正式環境不要設**（設了，金鑰會被送到那個網址）。
- 建議在 Anthropic Console 為這把金鑰建專用 workspace 並設花費上限，是 Onden 之外的最後一道保險。

## `VAPID_*` 與鎖屏提醒（Web Push）

任務提醒在手機鎖屏、分頁被凍結時也要準時響，靠伺服器用 Web Push 送。三個變數都設了才會出現（任何一個沒設、或金鑰不能用，
功能整個不出現，不是灰掉；後端只在啟動時警告一次）：

| 變數 | 內容 |
| --- | --- |
| `VAPID_PUBLIC_KEY` | 公鑰（base64url）。瀏覽器訂閱時用，可以公開。 |
| `VAPID_PRIVATE_KEY` | 私鑰（base64url）。**只放 `/srv/onden/shared/.env`**，不進映像、不進 log、不進備份。 |
| `VAPID_SUBJECT` | 推播服務出事時能聯絡你的位址：`mailto:你的信箱` 或 `https://你的網址`。 |

- 產生一組（VPS 沒有 openssl 與 python3，用 node；兩條擇一）：
  - 在後端容器內：`docker compose exec backend node -e "const k=require('web-push').generateVAPIDKeys();console.log('VAPID_PUBLIC_KEY='+k.publicKey+'\nVAPID_PRIVATE_KEY='+k.privateKey)"`
  - 在筆電上：`npx web-push generate-vapid-keys`（輸出的 Public Key／Private Key 對應上面兩個變數）。
- 寫進 `.env` 後重啟 backend（`docker compose up -d backend`）。**換一組金鑰，所有裝置要重新開啟提醒**（舊訂閱是綁舊公鑰的），所以產生一次就保管好。
- 訂閱（裝置位址與加密金鑰）存在資料庫 `push_subscriptions`，備份會帶；它們不是登入憑證，但仍不要公開。
- 送出的內容只有任務標題與提醒時間，不含筆記內文。同一個提醒時刻只送一次（記在 `push_reminder_sent`），多個 backend 行程不會重送。
- 裝置端限制：iOS 要先「加到主畫面」才收得到推播；Android 的 Brave 預設關閉 Google 推播服務，要到 Brave 設定開「使用 Google 服務進行推播通知」。

## 自己的裝置之間的同步：先升伺服器，再升裝置（2026-12-10）

只在 `ONDEN_PEER_TRANSPORT` 開著時有關（2026-12-19 起預設開，伺服器、桌面版、瀏覽器版都是；上面「環境」）。交換的每一步由裝置發問，伺服器對它不認得的欄位一律拒收（`routes/peer.ts` 的 `.strict()`）。
所以**順序是伺服器先、裝置後**：

1. 先部署伺服器，確認健康檢查與版本號（上面「部署步驟」）。
2. 再更新桌面版（之後手機）。
3. 新版裝置遇到舊版伺服器也不會卡住：伺服器每次回答 `have` 都說它讀得懂的交換版本（`services/peerExchange.ts` `PEER_EXCHANGE_VERSION`），
   裝置記在自己的 `hub` 列（migration 283 `centre_exchange`），只對說過讀得懂的伺服器送新的欄位（例：「值班」`duty`）；伺服器升級後，下一次交換起才帶。
   伺服器退回舊版時，那一次交換被拒（`peer_centre_older`），裝置忘掉記下的版本，一分鐘後的交換就不帶，不會一直失敗。
4. 交換的字（步驟的請求內容）多一個欄位時：`PEER_EXCHANGE_VERSION` 加一、在它的註解多寫一行，裝置只在版本夠時送。這和資料形狀（`SYNC_DATA_SHAPE_VERSION`）不同：
   資料形狀變了，兩台在兩邊都升級之前不交換（`bundle_data_shape`）。

## 移除 Apache AGE 的部署順序（2026-10-31）

AGE 從未被產品程式使用。拆兩步，**順序不可顛倒**：

1. 先部署含遷移 `158_drop_age` 的版本（映像仍含 AGE）：遷移在沒有 AGE 圖時 `DROP EXTENSION age`；有圖就失敗並停下，不刪資料。
2. 遷移 `158_drop_age` 套用成功（部署紀錄有記）之後，才換成不含 AGE 的映像（映像不再編譯 AGE，`shared_preload_libraries` 只剩 `pg_stat_statements`）。
   自架者升級要把自己的 compose／設定檔裡的 `age,` 一併拿掉，否則 Postgres 找不到 `age.so` 而無法啟動。

全新安裝不再建立 AGE；舊備份還原時由 `scripts/lib/strip-age.sed` 略過 age 相關項目（`restore.sh`、`restore-drill.sh`）。

## 升級含 migration 201（自動建立的項目換 id）前（2026-11-14）

這個 migration 改寫既有資料的 id（收件匣／技能／網站設定標籤、設定筆記、預設／系統／個人空間、這些空間的任務筆記與日記），
只有擁有者看過正式環境的預覽數字並同意後才部署：

1. 在唯讀連線跑 migration 檔頭的預覽查詢（`packages/backend/db/migrations/201_derived_ids_function_ref_stamps.sql`），看每個用途改幾列、保留哪幾列與原因。
2. 讓工作佇列清空再部署：`SELECT count(*) FROM outbox WHERE status = 'pending'` 為 0（預覽的「left as is」列也會數出指到舊 id 的待辦）。
   還在排隊、指到舊 id 的工作（例如某則被換 id 的筆記的 `embed`）會像刪掉的筆記一樣失敗並重試到放棄；下次編輯會重新排入。
3. 部署前先做整庫備份並跑還原演練（`scripts/restore-drill.sh`；migration 已宣告 `-- drill: allows notes_gone`）。
4. 部署後：開著的分頁與離線佇列裡指向舊 id 的寫入會落空（`membership_epoch` 已加一，裝置重讀可讀範圍）；請使用者重新整理。

## 部署前後的檢查：一筆寫入的標記只說一件事（2026-12-14）

一筆寫入（來源 `origin`、序號 `seq`）的每個標記與頭，都要說同一個時鐘讀數、同一個作者與裝置；說兩種的，別台從這台加入時整個工作區被拒（`join_stamp_conflict`），
現在伺服器做快照前就先拒（`snapshot_stamp_conflict`，紀錄寫出是哪幾筆，最多 5 筆；全部要看用下面的加入演練）。2026-11-23 正式站留下一筆（刪除筆記裡的任務行時，部分寫入早於寫入入口，沒有作者），
migration 309 修這一種（只有「有的標記沒寫作者與裝置、其餘都同一位」的）；規則與為什麼在 `packages/backend/db/migrations/309_one_write_one_author.sql` 檔頭。

- **部署含 309 的版本前**：在唯讀連線跑 309 檔頭的預覽查詢，看哪幾筆會修（`repair`）、哪幾筆留著與原因（`left: …`）。有 `left` 的先停下來回報擁有者。
- **讓裝置加入之前**：用部署前的備份跑加入演練 `scripts/join-dry-run.sh <backup-dir>`。它先跑 migration（309 修得了的就修掉），再列出每一筆仍說兩種內容的寫入；
  只要還有一筆，快照在讀第一頁前就被拒，演練停在中心這半（「中心這半沒有讀出快照」），其他會讓加入失敗的問題要等這些修掉、再跑一次才看得到。
  不另寫一份查詢。判斷的定義只有一份：`packages/backend/src/spine/stamps.ts` 的 `STAMP_NUMBER_CLASH_SQL`（加入的最後一步與快照來源都用它；
  測試裡每個交換結束與路由寫入的隨機測試也檢查它）。309 之後應該一筆都沒有；有的話不要讓裝置加入，回報擁有者。
