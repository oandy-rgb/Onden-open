# 登入不用驗證碼；用真實 IP 限速

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/backend/src/auth.ts, packages/backend/src/authClientIp.ts
> 驗證：packages/backend/src/test/authClientIp.test.ts#gives two client IPs separate buckets；packages/backend/src/test/authClientIp.test.ts#ignores a client-supplied X-Forwarded-For

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-24（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

登入只用帳號密碼，不寄驗證碼；暴力破解靠依真實來源 IP 的限速擋。

## 為什麼

驗證碼依賴寄信，自架者最麻煩；限速足以擋暴力嘗試。

## 現況：登入強度與限速

- 限速是登入函式庫的預設值，只在正式環境開、記在記憶體：登入、註冊、改密碼這幾條路各自按來源 IP 計次：和上一次放行相隔不到 10 秒就累加，累到 3 次後回 429；隔滿 10 秒沒有放行才歸零（所以每 9 秒試一次，第 4 次仍被擋）。沒有以帳號為單位的限速。
- 沒有多因素驗證。GitHub 或 Google 登入一律當成最低強度（單因素）：不讀也不要求對方回報的驗證方式或時間。需要「剛剛確認過本人」的動作只認 Onden 密碼，沒有密碼的帳號會被拒絕（`services/freshProof.ts`）。
- Google 只走轉址流程：頁面自己遞來的 ID token 不收；換碼拿到的 ID token 要通過 Google 公鑰驗簽章，而且發行者正確、是發給這台伺服器的用戶端 id、沒過期（伺服器時鐘誤差超過 30 秒會登不進）。

## 例外

—

## 相關檔案與狀態備註

- packages/backend/src/auth.ts（`emailAndPassword`）
- packages/backend/src/authClientIp.ts
- [自架 HTTPS](../self-host/https.md)（反向代理必須覆寫 `X-Forwarded-For`）
