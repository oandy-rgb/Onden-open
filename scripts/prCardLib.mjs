// 驗收卡：每張 PR 說明最上面的五欄，業主只讀這一段（業主 2026-11-20 採用，取自 Tolaria 的 Ready for QA）。
// 檢查在守門通道（scripts/publishCheck.mjs，PR 的 CI 帶 PR 說明）；scripts/public-mirror/public-push.sh 推公開庫前也讀 PR 說明，缺卡就不推。
// 測試：packages/markdown/src/test/guards/prCard.guard.test.ts。
//
//   ## 驗收卡
//   **改了什麼**：一兩句，給使用者看的話
//   **怎麼試**：2–4 步
//   **證據**：修 bug 是「修前失敗、修後通過」的輸出；改畫面是改前改後的截圖或錄影；改 CI 是綠的那一輪
//   **測了什麼**：一行
//   **沒測到什麼**：沒測到的（例如沒有真機）；全都測到就寫「無」
//
// 動到觸控、鍵盤、手寫這些「瀏覽器模擬不準」的檔案時，「證據」或「沒測到什麼」要提到「實機」：
// 有實機就寫在證據裡，沒有就寫在沒測到什麼裡，讓業主用自己的裝置驗（2026-11-20：平板游標被工具列蓋住，修正當初只在手機上驗過）。
//
// 動到畫面的 PR（2026-12-10 起開的）在卡後面還要一段「## 畫面」：列出操作那個畫面的腳本，CI 拿改前改後的建置各跑一次、出對照圖。
// 哪些檔算畫面、那一段怎麼讀，只在 scripts/uiChangeLib.mjs；寫法給作者看的在 packages/frontend/e2e/screens/README.md。
//
//   ## 畫面
//   - packages/frontend/e2e/screens/settingsLook.mjs

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { screensProblems, screensRequired, uiChange } from "./uiChangeLib.mjs";

export const CARD_HEADING = "## 驗收卡";
export const CARD_FIELDS = ["改了什麼", "怎麼試", "證據", "測了什麼", "沒測到什麼"];
/** 開始要求驗收卡的日子：之前開的 PR 不回頭補。 */
export const CARD_REQUIRED_FROM = "2026-11-21";

/** 瀏覽器模擬量不準、要實機證據的程式：觸控、螢幕鍵盤、手寫、行動版外殼。 */
export const DEVICE_PATHS = [
  /^packages\/frontend\/src\/lib\/editor(Keyboard|Touch|EndRoom)\b/,
  /^packages\/frontend\/src\/hooks\/use(Editor|Virtual)Keyboard\b/,
  /^packages\/frontend\/src\/lib\/touchHold\b/,
  /^packages\/frontend\/src\/lib\/ink\//,
  /^packages\/frontend\/src\/appShell\/head\.ts$/,
  /^packages\/frontend\/src\/components\/Mobile/,
];

/** PR 說明裡的驗收卡 → { 欄位: 內容 }；沒有卡回 null。內容是欄位標籤之後到下一個欄位或下一個標題之前的文字。 */
export function readCard(body) {
  const text = (body ?? "").replace(/\r/g, "");
  const start = text.indexOf(CARD_HEADING);
  if (start < 0) return null;
  const rest = text.slice(start + CARD_HEADING.length);
  const end = rest.search(/^#{1,2} /m);
  const card = end < 0 ? rest : rest.slice(0, end);
  const fields = {};
  const label = new RegExp(`\\*\\*(${CARD_FIELDS.join("|")})\\*\\*[：:]?`, "g");
  const marks = [...card.matchAll(label)];
  marks.forEach((m, i) => {
    const from = m.index + m[0].length;
    const to = i + 1 < marks.length ? marks[i + 1].index : card.length;
    fields[m[1]] = card.slice(from, to).replace(/<!--[\s\S]*?-->/g, "").trim();
  });
  return fields;
}

// The checkout the command runs in (the guard lane and public-push.sh run from the repository root; public-push.sh runs a copy of
// this file from a temp folder while the checkout holds the ref being pushed).
const inRepo = { exists: (p) => existsSync(join(process.cwd(), p)), readText: (p) => { try { return readFileSync(join(process.cwd(), p), "utf8"); } catch { return null; } } };

/**
 * 驗收卡缺了什麼（空陣列＝可以推）。changedPaths：這個分支相對 main 改到的檔。
 * createdAt：PR 開的時間；SCREENS_REQUIRED_FROM（scripts/uiChangeLib.mjs）之後開的、又動到畫面，才檢查「## 畫面」那一段。
 * files：讀這個分支的檔（預設讀工作目錄；測試傳假的）。
 */
export function cardProblems(body, changedPaths = [], { createdAt, files = inRepo } = {}) {
  const card = readCard(body);
  if (!card) return [`PR 說明沒有「${CARD_HEADING}」`];
  const problems = CARD_FIELDS.filter((f) => !card[f]).map((f) => `驗收卡的「${f}」是空的`);
  const device = changedPaths.filter((p) => DEVICE_PATHS.some((re) => re.test(p)));
  if (device.length > 0 && !/實機/.test(`${card["證據"] ?? ""}${card["沒測到什麼"] ?? ""}`)) {
    problems.push(`動到觸控／鍵盤／手寫（${device.slice(0, 3).join("、")}${device.length > 3 ? "…" : ""}），「證據」或「沒測到什麼」要寫實機的情況`);
  }
  if (screensRequired(createdAt)) problems.push(...screensProblems(body, uiChange(changedPaths, files.readText), files.exists));
  return problems;
}

/** 這張 PR 要不要驗收卡：在 CARD_REQUIRED_FROM（含）之後開的才要。createdAt 是 GitHub 的 ISO 時間。 */
export const cardRequired = (createdAt) => typeof createdAt === "string" && createdAt.slice(0, 10) >= CARD_REQUIRED_FROM;

// CLI（public-push.sh 用；守門通道經 scripts/publishCheck.mjs 呼叫 cardProblems）：PR_JSON='{"body":…,"createdAt":…}' node scripts/prCardLib.mjs <改到的檔…>
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const pr = JSON.parse(process.env.PR_JSON || "{}");
  if (!cardRequired(pr.createdAt)) process.exit(0);
  const problems = cardProblems(pr.body, process.argv.slice(2), { createdAt: pr.createdAt });
  if (problems.length === 0) process.exit(0);
  console.error(`驗收卡不完整（寫法見 scripts/prCardLib.mjs 與 .github/pull_request_template.md）：\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
