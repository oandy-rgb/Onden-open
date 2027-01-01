# 技能是功能，不是 #技能 標籤

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/backend/src/modules/skills/index.ts, packages/frontend/src/modules/skills/index.tsx
> 驗證：packages/backend/src/test/harnessSkills.integration.test.ts#lists no note skills while the workspace hasn't imported the skills module；packages/frontend/src/test/AppTopbarNavigation.test.tsx#features with only a tag (Skills) have no entry

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-31（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

技能（讓筆記成為 AI 技能）是模組功能，開關在功能設定，不靠一個叫 #技能 的標籤。
技能清單（開關、新增、匯入）在「AI」頁的「技能」分頁（擁有者 2026-12-29）；設定裡不留第二份，只留一個通往那裡的列。

## 為什麼

標籤不是狀態也不是功能開關（見標籤模型）。

## 例外

—

## 相關檔案與狀態備註

- packages/frontend/src/modules/skills/
- changes/2026-10-31-skills-as-function.md
- [技能與簡報](../architecture/skills-and-presentation.md)
