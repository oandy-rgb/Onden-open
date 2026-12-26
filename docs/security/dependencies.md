# 相依套件多久內要處理

> 狀態：現行
> 涵蓋：scripts/audit.mjs, scripts/lockfileCompleteLib.mjs, packages/backend/docker/runtime-packages.json, scripts/ci/mustFixLib.mjs, scripts/ci/guardTiers.json

這份寫「套件有漏洞或過舊時怎麼辦」。機器怎麼分級與記帳見 [testing.md](../agents/testing.md)「守門分級」。

## 有公告的漏洞

公告由 `scripts/audit.mjs` 查（只查正式出貨的套件），已收下的列在 `scripts/audit-baseline.json`，只准減少。

| 嚴重度 | 期限 |
| --- | --- |
| critical、high（新公告） | 立刻：不處理就不能合併任何改動 |
| moderate、low（新公告） | 3 天內；過期就停掉所有合併 |
| 已收下的 | 沒有期限。有修正版就升級並從基準刪掉；收下要擁有者同意 |

只有開發或建置時用的套件不在這個檢查裡。

### 檢查看不到的：打包好的檔案裡自帶的套件

這個檢查看鎖檔，看不到套件事先打包好的檔案裡自帶的東西。已知一處，**仍受影響**：流程圖用的是 `mermaid` 打包好的單一檔案
（`packages/frontend/src/lib/drawDiagram.ts` 載入），裡面自帶 DOMPurify 3.4.12。升級鎖檔裡的 `dompurify` 換不到它，
出貨的授權清單寫的是鎖檔的 3.5.2，和這個檔案裡實際的版本不同。3.4.12 在這些公告的範圍內：

| 公告 | 嚴重度 |
| --- | --- |
| GHSA-hrxw-jjj6-2g2j | high |
| GHSA-55q2-fjhq-7xh7、GHSA-qm7q-q8h9-jg8q | moderate |
| GHSA-6688-9rhm-gjv2、GHSA-c6gr-qvv4-5v3f、GHSA-cg2g-xh64-v4q7、GHSA-mrv2-3pqr-j5jr | low |

追蹤在 [#2366](https://github.com/oandy-rgb/Onden/issues/2366)（保持開著）。同一大版本沒有可換的新版；`mermaid` 新的大版本尚未評估。
換 `mermaid` 版本時要看打包檔裡的版本。

## 一般更新

`.github/dependabot.yml`：npm 每週開升級 PR，GitHub Actions 每月。

## 來源與清單

- 每份 `package-lock.json` 只准從 npm 官方套件庫下載、且帶校驗碼（`lockfileComplete.guard.test.ts`）。它只查下載位置與校驗碼，不判斷要的是不是對的套件（名稱相近的冒牌套件照樣通過）。
- 清單是 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。
- 語意搜尋的執行環境不在鎖檔裡，建置映像與桌面版時另外安裝：版本固定寫在 `packages/backend/docker/runtime-packages.json`（安裝說明要一致，`embedderModels.test.ts` 查），Dependabot 不會替它開 PR，升版要手動改。它自己再相依的套件沒有鎖住。
