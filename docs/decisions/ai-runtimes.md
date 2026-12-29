# 加入 AI 角色只有 API 與 MCP 兩種；API 只能提建議

> 狀態：現行（最後確認 2026-12-07）
> 涵蓋：packages/backend/src/services/agentRuntime/api/**
> 驗證：packages/backend/src/test/harnessBoundary.test.ts#the server reaches a model service only from the api runtime directory；packages/backend/src/test/aiRuntimeKinds.integration.test.ts#are api and mcp, and nothing else is accepted

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-11-01（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

- 面板提問的 JPEG 只在最後一則使用者訊息上。Messages 轉成 `image` 區塊，Chat Completions 轉成 `image_url` 內嵌資料；純文字保留字串格式。實際能否讀圖取決於選用的模型。

AI 角色的跑法只有兩條：使用者自己的 Claude 透過 MCP／訂閱執行，或伺服器用**使用者自己的 API 金鑰**呼叫模型。兩條都受同一套工具、權限、寫入與紀錄約束；API 跑法只能提出修改建議（待審），由人接受。

## 為什麼

不新增全域金鑰、預設模型、直接寫入的模型迴圈（推翻 2026-10-23 的「不呼叫任何模型」，業主 2026-10-30 同意「加回來，但共用 MCP 架構」）。

## 例外

模型 SDK 只能在 `services/agentRuntime/api/` 內 import（`harnessBoundary.test.ts` 擋）。

## 工具回傳的圖（2026-12-07，issue #2495）

API 跑法的工具也就是 MCP 的工具；工具回傳的圖（`getNotePage` 的頁面、`getQuestionFile` 的附檔頁面、`getAttachment` 的截圖）現在交給模型，不再只留文字（`tools.ts` 的 `ToolResult.images`，各格式在 `protocols/` 自己的轉接檔裡放）。每段工作階段最多 `MAX_IMAGES_PER_SESSION` 張、`MAX_IMAGE_BYTES_PER_SESSION` 位元組（`limits.ts`）；服務拒絕帶圖的請求時（`run.ts`）同一輪拿掉圖重送一次，並在原處告訴模型這個模型看不到圖。細節見 [AI 協作的決定](../agents/decisions-ai-collaboration.md)「AI 看 PDF 的頁面」。

## 相關檔案與狀態備註

- packages/backend/src/services/agentRuntime/api/
- [AI 協作的決定](../agents/decisions-ai-collaboration.md)
- [harness](../architecture/harness.md)
- [交給 AI 代理](../architecture/agent-delegation.md)
