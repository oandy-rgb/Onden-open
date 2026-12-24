# 裝置同步測試中心（VPS 上的第二套伺服器）

> 狀態：現行
> 涵蓋：scripts/peer-test-centre.sh, docker/peertest/compose.override.yaml, docker/peertest/browser.compose.yaml, docker/peertest/browser.nginx.conf, docker/peertest/nightly.sh, docker/peertest/node-in-docker.sh, docker/peertest/onden-peertest-nightly.service, docker/peertest/onden-peertest-nightly.timer, docker/peertest/report-filter.sh, docker/peertest/report-templates.txt

何時讀：要拿真的裝置（桌面版、瀏覽器版、手機）對一份正式資料的複本測自己的裝置之間的同步、要重建或重置測試中心、要在測試中心打開或關掉 `ONDEN_PEER_TRANSPORT`（2026-12-19 起預設就是開，見[deploy.md](deploy.md)「環境」），或要拆掉它時。
擁有者 2026-12-14 同意在正式 VPS 上架這一套：**正式站一個位元都不碰**，資料是正式備份的複本，只在 tailnet 內看得到。

## 是什麼、在哪裡

| 項目 | 測試中心 | 正式站（對照） |
| --- | --- | --- |
| 網址 | https://oandy-vps.tail9249f1.ts.net:8443 （`tailscale serve --https=8443`，tailnet only） | https://oandy-vps.tail9249f1.ts.net |
| Compose project | `onden-peertest` | `onden-vps` |
| 目錄 | `/srv/onden-peertest`（`releases/<sha>`、`current`、`.env` 模式 600、`RESTORED_FROM`、`build-*.log`） | `/srv/onden` |
| 對外埠 | `127.0.0.1:5190`（只有 nginx） | `127.0.0.1:5180` |
| 映像 | `onden-peertest-<postgres\|backend\|frontend>:latest`（從 `sync/next` 建） | `onden-vps-*` |
| 磁碟區 | `onden-peertest_postgres_data`、`_content_data`、`_hf_cache` | `onden-vps_*` |
| 記憶體上限 | postgres 768m、backend 640m、frontend 256m、nginx 64m，加上瀏覽器版的 nginx 32m（合計約 1.72 GiB；主機沒有 swap，兩套都在跑時還有約 4.6 GiB 可用；為什麼 postgres 是 768m 見下方「記憶體」） | 不設 |
| 瀏覽器版（給手機當裝置） | https://oandy-vps.tail9249f1.ts.net:10000 （`tailscale serve --https=10000` → `127.0.0.1:5191`，compose project `onden-peertest-browser`，靜態檔在 `/srv/onden-peertest/browser`，nginx 32m） | https://onden.o-andy.com（公開，傳輸關） |

同一份 `compose.yaml`，加上 `docker/peertest/compose.override.yaml`（記憶體上限、網路、關掉 `backup` 服務、補幾個開關）；`build` 每次把執行腳本那份 checkout 的 override 放進 release，所以應用程式來自指定的 commit，測試中心自己的設定來自腳本（比這份檔案舊的 commit 也照樣建）。
`.env` 由 `setup` 產生，祕密是新的（`POSTGRES_PASSWORD`、`BETTER_AUTH_SECRET`），**不從正式站的 `shared/.env` 複製任何東西**。

## 不往外送（複本裡有真資料，它要求的外部動作一律不能發生）

三層，任何一層單獨就擋得住：

1. **沒有出去的路**：postgres、backend、frontend 只接在 `inside`（`internal: true` 的 Docker 網路），沒有任何對外路由；只有 nginx 另外接 `edge`，用來發佈 `127.0.0.1:5190`。
   所以 RSS 抓取、外部行事曆、GitHub 備份／Pages 推送、Web Push、AI 呼叫、連結預覽（`safeFetch`）、下載嵌入模型都連不出去，只會在紀錄裡失敗。
   測試中心當同步的「中心」時是裝置來連它，不需要它往外連。
2. **該有的鑰匙一把都沒有**（`.env` 刻意不設；`compose.yaml` 的預設是空字串）：

   | 不設的變數 | 沒有它時 |
   | --- | --- |
   | `ONDEN_SECRET_KEY` | AI 的 API 跑法不出現；資料庫裡的 API 金鑰（`ai_credentials`）與外部行事曆網址（`external_calendars.url_ciphertext`）解不開 |
   | `VAPID_PUBLIC_KEY`／`VAPID_PRIVATE_KEY`／`VAPID_SUBJECT` | 鎖屏提醒（Web Push）不出現、不送；複本帶來的 `push_subscriptions` 用不到 |
   | `GITHUB_TOKEN`、`GITHUB_PAGES_*`、`GITHUB_BACKUP_*` | 不推 GitHub 備份、不推 Pages |
   | `GITHUB_CLIENT_*`、`GOOGLE_CLIENT_*` | 沒有社群登入 |
   | `ONDEN_ANTHROPIC_BASE_URL`、`ONDEN_AI_BASE_URL_OVERRIDE`、`SAFE_FETCH_ALLOW_PRIVATE` | 測試用的轉向都不開 |

   另外明設：`EMBEDDING_MODE=stub`（不下載模型）、`ONDEN_AGENT_SESSIONS=off`（AI 工作階段整個關）、`ONDEN_SIGNUP=first-only`（複本已有帳號，不能註冊新帳號）。
   正式站目前也沒設 GitHub、VAPID 這些；這裡寫明是為了以後正式站加了也不會跟著進來。沒有寄信的功能（後端沒有 SMTP 設定）。
3. **還原時取消排隊中的外部工作**：`reset` 在後端啟動**之前**，只在測試中心的資料庫把 `outbox` 裡 `pending`／`pending_approval` 的列改成 `dead`，
   `last_error` 寫「peer test centre: cancelled after restore from manual-…」。不刪：排了什麼看得到。這包括所有種類（`github_backup`、`pages_push`、`rss_fetch`、`api`、
   `tag_pack`、`git_commit`、`embed`、`site_bundle` …），只碰本機的那幾種一併取消也無妨：測試中心重新編輯時會再排。`outbox` 是每台自己的佇列，不隨同步交換。
   之後在測試中心產生的外部工作照樣排進 `outbox`，由第 1、2 層擋下（失敗、重試到放棄）。

外部行事曆、RSS 訂閱、推播訂閱這些**同步資料**不改：改了會讓複本和正式資料在同步上分岔，而它們本來就因第 1、2 層做不了事。

## 和正式站的界線

- 不動 `onden-vps` 的容器、磁碟區、`/srv/onden/shared/.env`、資料庫。只**讀** `/srv/onden/backups/manual-*`、`/srv/onden/backups/scheduled/`（每夜演練）與 `/srv/onden/deploy.lock`。
- **兩邊的建置不同時跑**（主機沒有 swap，兩份映像建置一起跑會擠掉正式站）：測試中心的 `build` 先拿自己的鎖（`/srv/onden-peertest/lock`，內容以 `build` 開頭），
  再看正式站：`deploy.lock` 在（switch、rollback、還原）或有 `compose -p onden-vps … build` 的行程（`deploy-vps.sh build` 不拿 `deploy.lock`）就拒絕，每建完一個服務再看一次。
  反過來，`scripts/deploy-vps.sh build` 看到測試中心的鎖寫著 `build` 就拒絕（結束碼 3），等它建完再跑。`deploy-vps.sh switch` 結尾的 `docker builder prune` 會弄壞旁邊正在跑的測試中心建置，所以測試中心那邊也看 `deploy.lock`。磁碟到 85% 不建。
- 還原用同一支 `scripts/restore.sh`（先整份驗過、載入旁邊的新資料庫、**換新的節點編號**、對調名字），指向 `onden-peertest`。所以測試中心和正式站永遠是兩個不同的節點，
  在測試中心加入的裝置和正式站沒有關係。`restore.sh` 留下的 `onden_before_restore_*` 在這裡直接刪掉（整個都是複本）。
- 換一份備份給擁有者試加入之前，先跑 `scripts/join-dry-run.sh <備份目錄>`：拋棄式容器還原、以本分支的程式讀出快照、灌進全新的 PGlite，
  把會讓加入失敗的問題一次列完（同一寫入編號兩種內容、被拒的頁、哪張表哪些列／欄位不同、最後一步的回答）。2026-12-14 連兩次的失敗（`join_stamp_conflict`、
  `join_digest_mismatch` 的 `workspaces.modules_confirmed`，migration 308）它都事先看得到。
  正式資料的備份只在 VPS 上演（擁有者 2026-12-14：正式資料不離開 VPS）：`scripts/peer-test-centre.sh nightly-code <commit>` 再 `scripts/peer-test-centre.sh nightly`，
  每晚也自動跑一次（下面「每夜演練」）。
- 不要把 `onden-peertest` 加進 `cloudflared` 或任何公開入口；只用 `tailscale serve`。

### 登入：同一個主機名稱，cookie 共用

正式站的 `content/.auth-secret`（`.env` 沒設 `BETTER_AUTH_SECRET` 時後端自己產生的簽章祕密，`packages/backend/src/auth.ts`）不會進複本：`reset` 解開上傳檔後刪掉它。

瀏覽器的 cookie 不分埠，`:8443` 和正式站共用同一組 cookie 名稱。測試中心的 `BETTER_AUTH_SECRET` 是新的，正式站的 cookie 在測試中心無效（要重新登入），
**但在測試中心登入或登出會蓋掉這個瀏覽器裡正式站的登入**（回正式站要再登入一次）。用另一個瀏覽器設定檔或無痕視窗開測試中心。
帳號與密碼和備份當時的正式站相同。

## 記憶體

2026-12-14 12:15:59 UTC，postgres 在 512m 上限下被 OOM killer 殺掉一個連線（postmaster 自己重啟、做完 crash recovery，沒有掉資料）。被殺的那條正在跑
`storedNote`（`modules/website/publishing/latestSnapshot.ts`，筆記的「網站」狀態與網址）。核心的紀錄（`dmesg`）顯示：cgroup 裡 anon 約 441 MiB、shmem 約 52 MiB，
有 23 條連線，**每條都佔 22–25 MB 私有記憶體**，被殺的那條 36 MB。不是單一查詢吃掉幾百 MB，而是：

- 一條連線跑過真的查詢後就留著約 20 MB（glibc 不把釋放的大塊還給系統；測試中心實測：新連線 3.3 MB，讀一次 `content_nodes` 或讀一次快照 payload 後約 23 MB，閒置也不降）。
  後端的連線池最多 20 條（`PG_POOL_MAX`），一波同時進來的請求會一次開滿，再加上 LISTEN 與背景工作的連線；存內文副本另有最多 2 條（`db.ts` 的 `queryOnSeparateConnection`，一句就提交，不佔上面 20 條）。
- 最新快照的 `payload` 壓縮後 1.2 MB、展開 4 MB（75 篇筆記）。舊的 `storedNote` 每用一次 `payload->…` 就重新解壓一次（判斷是否下架那句還在逐篇比對的 WHERE 裡），
  又把筆記陣列展開成列兩次：跑過它的連線留著約 34 MB。改成只從 payload 取一次 `nodes`／`edges`／下架判斷、再用 jsonpath 找，留著約 24 MB，結果逐篇比對過一樣（75 篇＋不存在的 id＋3 條邊）。
- 會被算進同一個上限的還有碰過的 `shared_buffers`（128MB，跑久了會整塊碰到）。

所以 768m ≈ 23 條連線 × 約 25 MB ＋ 128 MB shared_buffers ＋ 核心約 20 MB，還留一點餘裕。若還是不夠，先在 override 的 `backend.environment` 加 `PG_POOL_MAX`（例如 10；`compose.yaml` 沒有轉這個變數，測試中心也不需要 20 條並行），不要再往上加：
主機沒有 swap，上限加總要遠低於可用記憶體。

## 指令（在筆電、repo 內；主機同 `scripts/deploy-vps.sh`，預設 tailnet 位址，別的位址用 `ONDEN_VPS_HOST`）

| 要做的事 | 指令 |
| --- | --- |
| 第一次：建目錄、`.env`、tailnet 埠 | `scripts/peer-test-centre.sh setup`（`tailscale serve` 不用 sudo 失敗時改用 sudo；都不行就印出要擁有者跑的那一行） |
| 建映像（不換正在跑的） | `scripts/peer-test-centre.sh build origin/sync/next`（依序建 postgres、backend、frontend，約 10 分鐘；`current` 指向它） |
| 啟動／換成剛建好的映像 | `scripts/peer-test-centre.sh up`（migration 在 backend 開機時套用） |
| 放一份新的正式資料進來 | `scripts/peer-test-centre.sh reset`（最新的 `manual-*`）或 `reset manual-<時間>`：測試中心裡的資料全部換掉，連上傳檔 |
| 瀏覽器版（給手機） | `scripts/peer-test-centre.sh browser`：在**筆電**用這份 checkout 的 HEAD 建（要乾淨；見下面「瀏覽器版」），上傳、`:10000`、`CORS_ORIGIN` |
| 看狀態 | `scripts/peer-test-centre.sh status`（版本、資料來自哪份備份、傳輸開關、容器、記憶體、`/api/site`、serve、瀏覽器版） |
| 停（資料留著） | `scripts/peer-test-centre.sh stop`；再起來用 `up`。只停測試中心，瀏覽器版的 nginx（`onden-peertest-browser`）照樣開著，頁面會連不到停掉的中心；要一起停就在主機上對那個 project 跑 `docker compose stop` |
| 拆掉 | `scripts/peer-test-centre.sh destroy --yes`：容器、磁碟區（複本資料）、映像、`:8443`、瀏覽器版的容器與 `:10000`、每夜演練的 timer；`/srv/onden-peertest` 本身印出指令讓人自己刪 |
| 每夜演練：安裝／更新腳本 | `scripts/peer-test-centre.sh nightly-install`（見下面「每夜演練」；`--no-timer` 只換檔案，timer 開或關維持原樣） |
| 每夜演練跑哪一版程式 | `scripts/peer-test-centre.sh nightly-code [<commit>]`（預設 `origin/sync/next`；`build` 成功後自動設成同一個 commit） |
| 現在跑一次 | `scripts/peer-test-centre.sh nightly`（正式站部署或建置中、測試中心有鎖時拒絕，不等） |
| 看報告 | `scripts/peer-test-centre.sh report [<YYYY-MM-DD>]`（預設最新一晚；加上它的程式落後 `origin/sync/next` 幾個 commit）；`status` 也印最後結果與下次時間 |

要一份比最新 `manual-*` 更新的資料：正式站的 `manual-*` 只在部署時產生；需要時由擁有者決定是否在 VPS 跑 `bash /srv/onden/shared/backup.sh`（會短暫停正式站的 backend），不由這支腳本做。

驗證（`up`／`reset` 自己會做前兩項）：backend `/health`、經 nginx 的 `/api/site` 200；從 tailnet 用真的瀏覽器開網址
（`node scripts/deployBootProbe.mjs https://oandy-vps.tail9249f1.ts.net:8443/ <localDbWorker-*.js>`，worker 檔名在 frontend 容器的 `/app/packages/frontend/dist/client/_astro`）。

## 每夜演練（正式資料，留在 VPS 上）

擁有者 2026-12-14 同意：這週三個擋住加入的問題都只在正式資料的形狀上出現，所以**每晚**用正式站最新的備份跑一次加入演練（`scripts/join-dry-run.sh`）
和還原演練（`scripts/restore-drill.sh --bootstrap`），程式是 `sync/next`。**正式資料不離開 VPS、不進公開 CI**：演練在 VPS 上跑，報告只有 id 與計數。

| 項目 | 內容 |
| --- | --- |
| 何時 | 每天 03:30（Asia/Taipei，隨機延後最多 10 分鐘）：systemd **使用者** timer `onden-peertest-nightly.timer`（`~/.config/systemd/user`；主機沒有 cron）。`oandy` 開了 linger，使用者的 systemd 不必登入也在跑。錯過的一晚（主機關機）不補跑 |
| 用哪份備份 | `/srv/onden/backups/` 裡最新的一份，**只讀、先複製**到 `nightly/work`：通常是正式站 `backup` 容器（`docker/backup/run.sh`）每 24 小時寫的 `scheduled/onden-<UTC>.sql.gz` 與 `onden-content-<UTC>.tar.gz`（目前約 13:01 UTC＝21:01 台北；`BACKUP_KEEP=1`），部署後則是更新的 `manual-<時間>/`（只取已經寫完 `SHA256SUMS` 的：`backup-vps.sh` 最後才寫它，寫到一半的不拿）。`backup` 容器的 `pg_dump` 本身就在一個唯讀快照裡讀，演練不自己連正式站的資料庫 |
| 格式 | 兩支腳本讀 `pg_dump -Fc`：純 SQL 的那份先載入一個拋棄式資料庫（無網路、有上限）再 `-Fc` 傾印出來；上傳檔去掉 `content/` 這一層重包成 `content.tar`（`site-bundles` 本來就不在裡面），補 `SHA256SUMS`。2026-12-14 對照過：同一天部署時的 `manual-*` 直接跑，加入演練的問題一模一樣 |
| 程式 | `nightly/code-current` → `nightly/code/<sha>`：`nightly-code` 從筆電上傳的 `git archive`，`nightly.sh prepare` 在 `node:22-alpine3.24` 容器裡 `npm ci --workspace=packages/backend` 並建好 `markdown`、`site`、`contract`（和伺服器映像的建置階段同一組；這一步有網路，但沒有任何正式資料）。主機沒有 node：兩支腳本找到的 `node`／`npx`／`npm` 是 `nightly/bin` 裡的 `node-in-docker.sh` |
| 資源 | 腳本與 docker 用戶端：`Nice=10`、`IOSchedulingClass=idle`、`CPUWeight=20`、`MemoryMax=1G`。容器（在 dockerd 的 cgroup，由 `docker run` 設）：node 2 GiB、postgres 1 GiB（`--memory-swap` 同值）、各 2 CPU、`--cpu-shares 256`。每個容器都加 `--oom-score-adj 1000`（記憶體不夠時核心先殺演練，不殺正式站）與 `--blkio-weight 100`。開始前要 `MemAvailable` ≥ 3800 MB、`/` 的空間 ≥ 備份大小的 3 倍加 2 GB；跑的時候（從複製備份開始，`prepare` 的 `npm ci` 也一樣）每 15 秒看一次，記憶體低於 700 MB 或空間低於 1 GB 就停。2026-12-14 第一次：約 3 分鐘，最低 `MemAvailable` 約 4.3 GB（node 尖峰約 550 MB、postgres 約 530 MB） |
| 讓路 | 正式站在部署（`/srv/onden/deploy.lock`）或建置（`compose -p onden-vps … build`）、測試中心有鎖時：timer 那次每 5 分鐘再看，最多等 90 分鐘，還不行就這晚跳過；`nightly`（手動）直接拒絕。跑的時候拿測試中心的鎖（`nightly run …`），`deploy-vps.sh build` 與測試中心的 `build`／`reset` 這段時間都拒絕；每 15 秒看一次，正式站開始部署或建置就停下（整組行程收到 TERM，腳本自己的清理刪容器）並記 ABORTED |
| 出不去 | 每個容器有 `onden-peertest-nightly=1` 標籤，結束（或 `ExecStopPost` 的 `nightly.sh cleanup`）時連匿名磁碟區一起刪。裝著正式資料的容器都沒有對外的路：兩支腳本的拋棄式 postgres 一開始就接在 `onden-peertest-nightly`（`docker network create --internal`，由 `ONDEN_DRILL_RUN_ARGS` 帶進去），所以從 `pg_restore` 起就出不去；格式轉換的資料庫 `--network none`；node 要連資料庫時進那個 postgres 的網路命名空間（`127.0.0.1:5432`；它若接在別的網路上先拔掉，接的不是 internal 網路就拒絕），其他時候 `--network none`。internal 網路上沒有發佈的埠，兩支腳本這時用 5432 |
| 報告 | `/srv/onden-peertest/reports/<日期>.txt`（模式 600，留 14 天）：結果、程式、備份與它的年齡、兩支各自的結果與時間、最低記憶體與空間，接著兩支的輸出，**用整行的允許清單**（`docker/peertest/report-filter.sh` 與 `docker/peertest/report-templates.txt`）：一行要整行就是腳本自己會印的某一行（`join-dry-run.sh`、`restore-drill.sh`、`joinDryRun.ts`、`drillInvariants.ts`、`drillMigrate.ts`、`drillBootstrap.ts`、`nightly.sh` 準備備份的那幾句），變動的地方只能是 uuid、`#` 短雜湊、數字、表名與欄名（取自 schema 與 migration 的 CREATE TABLE、ADD COLUMN 與 `snapshotTables.json`，不取註解或函式內容）、`drillInvariants.ts` 的計數與結構名稱、migration 名稱、PostgreSQL／加入的代碼、以表名開頭的約束名、演練暫存目錄的路徑，這一行才進報告；其餘整行不收，只記「幾行不收」。所以錯誤物件的 detail、`Key (…)=(…)`、COPY 的內容、引號裡的值、堆疊、媒體檔名、單獨的中文或英文字都進不來（守門：`nightlyReportFilter.guard.test.ts` 用這些造出來的行驗證全部被擋、真的輸出全部留下）。準備備份失敗的原因也走同一個過濾，不合就只寫「原因在 VPS 的紀錄裡」。來源也收斂：`joinDryRun.ts` 與 `drillInvariants.ts` 的錯誤只印 PostgreSQL 代碼、表名、約束名；`joinDryRun.ts` 把可能是內容的鍵、`drillInvariants.ts` 把缺漏的媒體檔印成 `#` 短雜湊，雜湊加了每次執行各自的隨機鹽（`ONDEN_DRILL_HASH_SALT`，兩支腳本各自產生），拿猜的標題或檔名在外面對不出來。沒刪改的完整輸出留在 `nightly/logs/<日期>.log`（600，14 天），不離開主機。沒有關於資料的結果的晚上寫 `<日期>.skip.txt`／`.aborted.txt`／`.error.txt` |
| 最後結果 | 每一支：PASS、FAIL（結束碼 1：資料裡找到問題）、ERROR（其他結束碼：2 用法或環境、130 被停、137 記憶體不夠被殺；或備份準備不起來：演練本身壞了，不是資料的結果）、SKIP。整晚：ABORTED（被停）＞FAIL＞ERROR＞PASS。`reports/LAST`：最後一個 PASS／FAIL 的一行摘要（含完整的程式 sha；`deploy-vps.sh` 讀它）；`reports/LAST-ATTEMPT`：最後一次嘗試，含跳過、中止、ERROR |
| 通知 | 不往外送任何東西：`scripts/peer-test-centre.sh status`／`report` 與每次 `scripts/deploy-vps.sh` 的 `build`／`switch`／`deploy` 一開始印出來；最後一晚 FAIL、在 3 天內、而且要部署的 commit 含有那晚的程式時，`--backend` 的 switch／deploy 停下，要 `ONDEN_IGNORE_NIGHTLY=1` 才照樣部署；其他情況大聲印出、照常部署（[deploy.md](deploy.md)「部署指令」） |

程式跟著 `sync/next`：`scripts/peer-test-centre.sh build origin/sync/next` 成功後會把每夜演練的程式設成同一個 commit；只想換演練的程式（不建映像）用
`nightly-code`。VPS 上沒有 git，所以報告只記 sha，`report` 與 `deploy-vps.sh` 在筆電上算它落後 `origin/sync/next` 幾個 commit。程式太舊（還沒有
`join-dry-run.sh`，或兩支腳本還不認得 `ONDEN_DRILL_RUN_ARGS`、不能設上限）時那一支記 SKIP，不在沒有上限的情況下跑。

2026-12-14 第一次（程式含 migration 308）：還原演練 PASS；加入演練 FAIL：一個寫入編號有兩種內容（`block_nodes`、`content_nodes`、
`note_anchor_places`，`join_stamp_conflict`，第 7 頁被拒），第 8 頁 `ai_edit_suggestion_items` 的外鍵不成立（`ai_edit_suggestions` 一列都沒進來，看來是跟著第 7 頁被拒），其餘的差異大多是這兩頁沒寫進去的列
（另有 `workspaces.owner_actor_id` 一列不同）。這是加入時會擋住的問題，要另外修；修好之前每晚都會是 FAIL。哪一個編號、哪些列，看 VPS 上的報告（`scripts/peer-test-centre.sh report`），不寫進 repo。

## 自己的裝置之間的同步：開與關

**業主 2026-12-19 決定：傳輸預設開，伺服器（含正式站）、桌面版、瀏覽器版都是**（「全都開 然後默認打開」，推翻原本「正式站仍關著」；[deploy.md](deploy.md)「環境」）。
一個值一種意思，定義在 `services/peerTransportSwitch.ts`：沒設、空值、`1` 都是開，**只有 `0` 或 `off` 是關**——空值不再是關。
測試中心不再是「唯一開著的地方」，但它仍是先試新版的地方（資料是正式備份的複本，只在 tailnet 內）。永久刪除重做的閘門早已打開（2026-12-14；不要改那個常數、不要設 `ONDEN_PEER_TRANSPORT_UNFINISHED_TEST`）。流程：

1. `scripts/peer-test-centre.sh build origin/sync/next`，再 `scripts/peer-test-centre.sh up`。
2. `scripts/peer-test-centre.sh transport on`：把 `.env` 的 `ONDEN_PEER_TRANSPORT` 設成 1（`.env` 沒有這一行就補上並說一聲；新建的測試中心 `.env` 一開始就寫 1），重建 backend 與 frontend（剛 `build` 還沒 `up` 時兩邊才會是同一版；沒變的容器不動）。起不來時腳本印出啟動紀錄裡的原因（多半是閘門還沒開：`transportStartProblem`）。
3. 瀏覽器版要連它時，在 `/srv/onden-peertest/.env` 的 `CORS_ORIGIN` 加上那份瀏覽器版的來源（逗號分隔，原本的測試中心網址留著），再 `up`
   （[瀏覽器版](../architecture/browser-app.md)第 20 節）。瀏覽器版的開關在建置時決定（不設就是開；`ONDEN_PEER_TRANSPORT=0 npm run build:browser` 建出關著的）；
   公開的 https://onden.o-andy.com 那份從 2026-12-19 的決定起也是開的（下一次發布起），`--peer-test` 那份不要發布。
4. 裝置那一邊也要是開著傳輸的建置（現在預設就是；桌面版環境裡不要有 `ONDEN_PEER_TRANSPORT=0`）。**測試用的桌面版用另一個資料夾**，不要拿日常使用的那份去加入測試中心（下面「測試用的裝置」）。
5. 關掉：`scripts/peer-test-centre.sh transport off`：寫 `ONDEN_PEER_TRANSPORT=0`（**不是**空值：空值現在是開）。`status` 顯示 `transport on` 或 `off`。

順序和正式站一樣是「伺服器先、裝置後」（[deploy.md](deploy.md)「自己的裝置之間的同步：先升伺服器，再升裝置」）。

## 測試用的裝置（不動日常的安裝、不動正式站）

### 桌面版：`~/Applications/Onden-peertest.AppImage`

建法和 `scripts/deploy-clients.sh` 的桌面版一樣，只是產物換名字放，**不蓋掉** `~/Applications/Onden-0.1.0-x86_64.AppImage`（日常那份，`Onden.build` 記它的版本）：

```bash
# 在 origin/sync/next 的乾淨 checkout（根目錄已 npm ci）；約 3 GB、十來分鐘，和其他建置、完整測試不同時跑
sha=$(git rev-parse HEAD)
npm ci --prefix packages/desktop && ONDEN_BUILD_ID=$sha npm run build --prefix packages/desktop
cp packages/desktop/release/Onden-0.1.0-x86_64.AppImage ~/Applications/.Onden-peertest.part \
  && chmod +x ~/Applications/.Onden-peertest.part && mv -f ~/Applications/.Onden-peertest.part ~/Applications/Onden-peertest.AppImage
echo "$sha" > ~/Applications/Onden-peertest.build
```

用 `~/Applications/onden-peertest.sh` 開（不要直接雙擊 AppImage：那樣資料是日常那份）。它做三件事：

- `ONDEN_PEER_TRANSPORT=1`（傳輸現在預設就開，這一行只是寫明；`packages/desktop/src/backendProcess.mjs` 只在這個變數是關閉值 `0`／`off` 時才傳給後端）；
- `--user-data-dir=~/.local/share/onden-peertest`：另一個資料夾（帳號、PGlite、金鑰、Chromium 的 cookie 與本機資料全在裡面）。
  **資料夾由這個參數決定**：`ONDEN_DESKTOP_DATA_DIR` 是外殼依 `<userData>` 設給後端子程序的，在外面設它沒有作用。單一實例鎖也跟著資料夾，所以可以和日常的 Onden 同時開；
- 第一次開時寫 `desktop.json` 的埠 47831：日常那份偏好 47821，測試版先開而佔走它的話，日常那份要換埠、本機副本要重來（[桌面版](../desktop/README.md)「埠盡量固定」）。

```sh
#!/bin/sh
DATA="${ONDEN_PEERTEST_DATA:-$HOME/.local/share/onden-peertest}"
mkdir -p "$DATA"
[ -f "$DATA/desktop.json" ] || printf '{\n  "webPort": 47831\n}\n' > "$DATA/desktop.json"
export ONDEN_PEER_TRANSPORT=1
exec "$HOME/Applications/Onden-peertest.AppImage" --user-data-dir="$DATA" "$@"
```

第一次開：建立本機帳號（電子郵件填任何格式正確的位址），設定 › 資料與備份 › 「加入我的裝置」，伺服器填 https://oandy-vps.tail9249f1.ts.net:8443。
不用了：關掉 App，刪 `~/.local/share/onden-peertest` 與旁邊的 `onden-peertest.node-record.json`。
沒有畫面時的檢查（2026-12-14 做過）：`ONDEN_PEERTEST_DATA=<暫存資料夾> ~/Applications/onden-peertest.sh --ozone-platform=headless --remote-debugging-port=9333`，
等 `http://127.0.0.1:47831/health`，用 playwright-core 的 `connectOverCDP` 建帳號、打開設定 › 資料與備份，看得到「加入我的裝置」；`/api/peer/hub` 答 `{"state":"none"}`。

### 瀏覽器版（手機當裝置）：https://oandy-vps.tail9249f1.ts.net:10000

`scripts/peer-test-centre.sh browser`（在筆電，從一份乾淨、HEAD 是要測的 commit 的 checkout，根目錄已 `npm ci`）：

1. **在筆電建**（不在 VPS 建：主機沒有 swap、正式站也在那裡建）：`ONDEN_PEER_TRANSPORT=1 node scripts/build-browser.mjs --local-node`，
   產物是一般的 `packages/frontend/dist-browser`。**不是 `--peer-test`**（那份帶測試專用變數，不能給真資料用），也**不發布到公開的 Worker**。
   和 `deploy-clients.sh` 共用筆電上的那把鎖（`../.onden-clients.lock`），一次只跑一個重的建置。乾淨檢查不看這支腳本和 `docker/peertest`：
   測試中心自己的檔案來自執行的腳本（和 `build` 的 override 同一條規則），所以可以 checkout 較舊的 commit、留著新的腳本來建。
2. 照公開版的複製步驟（`scripts/deploy-browser.mjs`：發布前掃描、不帶建置副產品），加 `robots.txt`，上傳到 `/srv/onden-peertest/browser/releases/<sha>`，
   `current` 指過去（相對連結，換版不必重開容器；舊的留最新 3 份）。從上傳前到新版上線都拿著測試中心的鎖（`/srv/onden-peertest/lock`，建置完才拿），
   另一個 `browser` 或 `destroy` 不會同時改 `browser/` 底下的檔、`nginx.conf` 與 compose 檔。
3. compose project `onden-peertest-browser`（`docker/peertest/browser.compose.yaml`）：一個 `nginx:1.31-alpine`，只放靜態檔，`127.0.0.1:5191`；
   單頁應用的回退、`index.html`、`build.json`、`worker.js`、`media-sw.js`、`pglite.wasm` 這些沒有雜湊的檔不快取（`assets/` 底下有雜湊的才長期快取；`.wasm` 一律不快取）（有新版時頁面才看得到，[瀏覽器版](../architecture/browser-app.md) §12.5）。
4. `tailscale serve --bg --https=10000 http://127.0.0.1:5191`（443 是正式站、8443 是測試中心；tailscale 只准 443／8443／10000）。
   `PEERTEST_SERVE_PORT`／`PEERTEST_BROWSER_PORT` 設成 443 或兩個一樣，腳本一開始就拒絕（443 指過來會蓋掉正式站，`destroy` 會把正式站關掉）。
5. 把 `https://oandy-vps.tail9249f1.ts.net:10000` 加進 `/srv/onden-peertest/.env` 的 `CORS_ORIGIN`（原本的 `:8443` 留著；已經有就不動），重建 backend、等健康檢查。
   瀏覽器版問中心是跨來源的，沒有這一行頁面讀不到回答（browser-app.md §20）。

手機上：用 tailnet 裡的手機（Tailscale App 開著）以 Chrome 開 https://oandy-vps.tail9249f1.ts.net:10000 ，**先「加到主畫面」（安裝成 App）再用**，
然後右上角頭像（「我」）› 設定 › 資料與備份 ›「加入我的裝置…」，伺服器填 https://oandy-vps.tail9249f1.ts.net:8443（那一段的說明文字寫「這台電腦」，手機上也是同一個畫面）。

- **長期保留（`persist()`）**：頁面開機時會要（`lib/storagePersist.ts`），但這一版**還不會因為拿不到就拒絕當節點**（browser-app.md §21「還沒做」）。
  Android Chrome 不跳詢問，自己依互動程度決定；裝成 App（加到主畫面）、或允許通知的網站通常會拿到。沒拿到時空間吃緊會被瀏覽器清掉，這台就要重新加入；
  診斷資訊（說明頁）的「瀏覽器答應長期保留」看得到結果。
- 無痕視窗不能用（存不下來：`peer_copy_not_kept`）。
- 和正式站同一個主機名稱，但 `:10000` 是另一個 origin：本機資料（IndexedDB、OPFS）和正式站、測試中心的頁面分開。

驗證（`browser` 自己做第一項）：`127.0.0.1:5191/build.json` 是那個 commit；從 tailnet 用無頭 Chromium 開 `:10000`，頁面起來、worker 起來，
頁面裡對 `:8443/api/peer/pair/request` 的 CORS 預檢回 `Access-Control-Allow-Origin: https://oandy-vps.tail9249f1.ts.net:10000`。
2026-12-14（29add7ec3，無頭 Chromium 模擬 Pixel 5，**不是實機**）：`worker.js` 起來、自己的 `/api/peer/hub` 答 `{"state":"none"}`、沒有頁面錯誤；
從頁面跨來源讀 `:8443/api/site` 200（預檢也過）；設定 › 資料與備份有「加入我的裝置」；`persisted()` 是 false（無頭、沒安裝，預期中）。沒有真的配對。
