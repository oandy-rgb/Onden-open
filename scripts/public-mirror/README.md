# 公開庫（Onden-open）跟著私人庫

> 狀態：現行（最後確認 2026-12-20）
> 涵蓋：scripts/public-mirror/*.sh, scripts/public-mirror/removed-paths.json, scripts/public-mirror/removedPaths.mjs, .github/workflows/public-mirror.yml

業主 2026-11-15／16 的決定：分散式做完之前，私人庫開發、公開庫跑完整檢查；兩邊的程式必須一模一樣。
之後公開庫會變成正本（切換另外公告）。

- 鏡像拿掉哪些路徑只有一份資料：`removed-paths.json`（單一檔案、整個資料夾、`docs/` 底下的圖片副檔名）。`public-push.sh`、`verify.sh` 與文件檢查器（`scripts/check-md-links.mjs`：文件提到的路徑在鏡像裡不存在，且符合這份清單，不算過時）都讀它，用 `removedPaths.mjs`；要多拿掉什麼，只改那個檔。
- `public-push.sh <私人庫的 ref> <公開庫的分支>`：把那個 ref 的內容去掉 `docs/` 底下的圖片與
  `docs/research/scan-2026-11-14/`、`docs/deploy-log.md`（部署紀錄留在私人庫，業主 2026-11-16）與 `.github/dependabot.yml`（Dependabot 只在私人庫開 PR，2026-11-20），指向它們的連結改成文字，檢查確實去乾淨，做成**一個**提交推到公開庫
  （疊在公開庫那個分支上；新分支疊在公開庫的 main 上）。私人庫的提交歷史永遠不會被推過去。
  推之前會比對「這次比公開庫多了什麼」：新增的圖片、影片、壓縮檔、資料庫檔、金鑰檔、超過 1 MiB 的檔案、
  看起來像金鑰或權杖的文字，任何一種都停下來不推（看過清單確定要公開，才用 `PUBLIC_PUSH_ALLOW=1`）。
  那一個提交的訊息會帶上守門要讀的書面聲明：私人提交裡的 `ratchet-override:`、「文件不需要更新：<原因>」與「公開前已看過：<原因>」行，
  以及私人提交或這個分支的 PR 說明裡宣告了「不需要更新說明」（有一行以它開頭；句子中間提到、HTML 註解裡的不算，判斷在 `scripts/changesLib.mjs`）時，單獨一行「不需要更新說明」（這些行同樣經過金鑰／位址檢查）。
  分支沒有自己的 PR 時（車班：main 合了幾張 PR），改讀 head 在這個分支裡、還不在 main 的開著的 PR，因為整班是一份 diff，一張的豁免不能蓋過另一張：
  「不需要更新說明」與「文件不需要更新：」各自只有每一張都寫了（寫在 PR 說明或它自己的提交訊息；疊在另一張上時不算下面那張的；車班自己的合併提交寫的算整班）、而且車班裡每個不在 main 的提交都屬於其中一張時才帶（說明是空的那張也算一張沒寫；車班建好後又推了新提交或已關掉的 PR，它的舊提交找不到主人，就都不帶並印一行原因）；
  `ratchet-override:` 不從 PR 說明帶（擁有者同意的是那一張，不能讓同班的其他張搭便車），車班要放寬只能寫在提交訊息裡。
- 推之前的三道檢查（驗收卡、會公開什麼、要公開的提交訊息）和守門通道是同一份程式：`scripts/publishCheck.mjs`（公開庫改當正本後，public-push 不用了，檢查仍在守門通道）。
- 推一個有 PR 的分支之前，讀 PR 說明的「## 驗收卡」（`scripts/prCardLib.mjs`，AGENTS.md「交付紀律」）：2026-11-21 起開的 PR 缺卡或有空欄就不推；動到觸控／鍵盤／手寫的檔案時，卡裡要提到實機。
- 公開庫收到推送就自己跑 CI（`.github/workflows/ci.yml`，業主 2026-11-20）：守門與全部完整檢查，只有完整 E2E 仍要手動
  （`gh workflow run ci.yml --repo oandy-rgb/Onden-open --ref <分支> -f fullstack=true`）。push 沒有 PR 說明，守門從上面那個提交訊息讀聲明。
  分支必須含有 main 這版的 `ci.yml`（先併 main），否則推上去不會自己開始。
- [公開 CI 分支優先順序（擁有者於 2026-12-20 確認）](https://github.com/oandy-rgb/Onden/pull/2258#issuecomment-7877854428) 只適用以下四種分支名稱。只在推送前檢查，已啟動的工作不取消，手動啟動工作流程也不經過此腳本。
  分支 `look/*`、`acc-look-*`（外觀）推上去之前，`public-push.sh` 用 `gh run list --status queued`／`in_progress` 查公開庫；有 `acc-91-train*`、`acc-b3-*`（分散式）的 run 排隊或在跑，就不推，印出是哪個 run、從什麼時候起，並說怎麼等。
  明確要推就加 `--yield-override "<原因>"`（原因會印在輸出）。分散式與其他分支不受影響、也不查 GitHub；查不到時對外觀分支也擋（可用覆蓋）。
  哪些分支算分散式、哪些要讓，只寫在 `ciPriority.sh` 的兩個清單；自測 `ciPriority-selftest.sh`（假 `gh`，守門通道跑）。
- `verify.sh`：只讀。證明公開庫的 main 等於它提交訊息裡寫的那個私人庫提交，差別只有被排除的檔案與指向它們的連結。
- `.github/workflows/public-mirror.yml`：私人庫的 main 每次有新提交，自動跑上面兩個（密鑰 `PUBLIC_MIRROR_KEY`
  是公開庫的一把只能寫公開庫的 deploy key）。**2026-11-17 起先關掉**：私人庫的 Actions 額度用完，業主不提高上限
  （每月重置）；同一天私人庫的 `CI` 也關掉，守門檢查改在公開庫跑（2026-11-20 起每次推送自動跑）。
- 沒有自動同步的期間：**誰合併到 main，誰接著跑** `bash scripts/public-mirror/public-push.sh origin/main main`
  （它推完會印出公開庫的提交；再跑 `verify.sh` 確認）。
- 擋住不一致的兩道關卡（都問 `verify.sh`，測試在 `packages/markdown/src/test/guards/publicMirror.guard.test.ts`）：
  1. `public-push.sh` 推任何 main 以外的分支之前：公開庫的 main 不是私人庫現在的 main 就不推，並說要先同步。
     每個 PR 合併前都要推到公開庫跑完整檢查，所以落後最多撐到下一次送檢。
  2. `scripts/deploy-vps.sh build`：同樣的檢查，不一致就不建置（公開庫連不上時才用 `DEPLOY_WITHOUT_MIRROR=1`，並寫進部署紀錄）。

規則：
- 方向只有一個：私人庫 → 公開庫。不從公開庫拉任何東西回私人庫。
- 驗收用的分支叫 `acc-<工作階段>-<主題>`；公開庫的 `main` 只由這個工作流程或 `public-push.sh origin/main main` 更新。
- PR #1582、#1626、#1567（傳到我的手機的安全審查與它審的分支）及由它們衍生的內容，不得推到公開庫。
- 不要在 `docs/` 加圖片，不要把真實筆記內容寫進測試資料或文件：推上去就是公開的。
- 推送 `public-push.sh <ref> <分支>`：不是 main 的分支一律是「公開 main ＋ 一個 commit」，蓋掉公開庫上那條分支原本的內容（強制推送），所以 `<ref>` 必須已經包含私人 main（先併 main）。2026-11-22 前是疊在公開分支舊的 commit 上，分支的基準停在舊 main，守門把 main 之後多出的東西都算成這條分支的改動。
- 要完整端對端就加 `--fullstack`：同步 commit 帶一行 `ci-fullstack: true`，推送觸發的那次 run 就會跑完整端對端，不用再手動開一次（手動那次會取消推送的那次）。
- 同一棵樹不重跑（`scripts/ci/sameTreeReceipt.sh`，ci.yml 的 `receipt` 工作）：已有一次跑完、必跑工作全綠的 run 是同一棵 git 樹，這次就沿用它，重的工作跳過、摘要寫出沿用哪一次。批次分支測過後合進 main，同步上來的 main 通常就是同一棵樹。完整端對端、排程的 run、PR 不沿用。「同一棵樹有沒有全綠的 run」只有一份判斷（`scripts/ci/greenRunLib.sh`），收據和下面的合併閘門共用。
- 合併只經過合併閘門（`scripts/ci/mergeGate.sh [--merge] <測過的 ref> <PR>…`，2026-11-23）：公開 CI 對 `<測過的 ref>` 那棵樹有一次必跑工作全綠的 run，或紅的每一則都是 main 已知紅清單（`scripts/ci/known-red-on-main.json`，規則見 [testing.md](../../docs/agents/testing.md)）上的測試、失敗訊息符合、這班車沒碰到它的範圍；清單上沒有到期的條目；每個 PR 的 base 是 main；每個 PR 的 head 都還是測過的那一版（測完之後沒再推）；今天的 main 加上這些 PR 等於測過的那一份（main 之後自己改的檔與產生的檔除外）；每個 PR 最新一則寫著「審查結論：」的留言是「可合併」，而且「已知缺口：」是「無」或附上擁有者放行的連結。合完之後，main 上產生的檔（入口目錄、第三方聲明）換成測過的那一份：閘門自己開一張 PR 合進去（每個 PR 只帶自己那份，一張張合會留下其中一份；2026-11-23 main 的守門因此變紅）。完整端對端有已知紅燈的基準，不在必跑工作裡，合併批次前要自己看。本機的 Claude Code 掛鉤（`~/.claude/hooks/merge-gate-only.sh`）拒絕直接打 `gh pr merge`。閘門自己的測試：`scripts/merge-gate-selftest.sh`（守門通道跑）。
- 守門分兩級（擁有者 2026-12-10；清單 `scripts/ci/guardTiers.json`，規則見 [testing.md](../../docs/agents/testing.md)「守門分級」）：紅的只有 must-fix 檢查（守門通道上傳的 `guard-lane-tiers` 分級結果、CI 工作裡 must-fix 的測試檔或步驟）時照樣合併，合完之後閘門把它記進 `scripts/ci/must-fix-on-main.json`（期限 3 天，每筆一張 issue；通過的刪掉並關 issue），以一張自己開的 PR 合進 main。帳本有任何一筆過期，閘門擋住每一張 PR，只收「一張、它的 run 裡過期的檢查通過、沒有新的 must-fix 紅」的那張。分級與帳本讀 `origin/main` 那一份。沒有 `guard-lane-tiers` 的 run 不能合併。
- 審查結論的寫法（給閘門讀）：一行 `審查結論：可合併`（或 `退回`），一行 `已知缺口：無`，或列出缺口並附 `擁有者放行：<擁有者說可以的留言連結>`。
- 動到畫面的 PR（`scripts/uiChangeLib.mjs`，2026-12-10 起開的）閘門另查（第 4b 項）：測過那一輪的 `Screens — before/after` 是綠的（`scripts/ci/screensGate.sh`），
  且最新一則有 `畫面已看：` 的留言逐點寫了通過（一點一行，每點寫「通過」或「不通過」；有不通過就不合）。讀留言的是同一個 `newest_comment_with`。
  `public-push.sh` 把這次帶著的每一張 PR（分支自己的 PR；車班就是 head 在車班裡、還不在 main 的每張開著的 PR）寫成提交訊息裡的
  `畫面要求：#N 新|舊 <它自己的改動>`、`畫面腳本：#N <路徑>`、`畫面不變：#N <原因>` 行（`scripts/uiChangeLib.mjs carry`，只用 REST），公開庫的 CI 逐張判斷。
