// 「這個分支改了畫面嗎、要拿什麼當證據」只有這一份判斷（業主 2026-12-09：改畫面的 PR 要真的操作改到的畫面、附改前改後的截圖才能合併）。
// 使用者：驗收卡（scripts/prCardLib.mjs：守門通道、public-push.sh、開 PR 前的 hook）、CI 的畫面前後對照（scripts/ci/screensGate.sh）、
// 合併閘門（scripts/ci/mergeGate.sh 讀「畫面已看：」）。寫法給作者看：packages/frontend/e2e/screens/README.md。
// 測試：packages/markdown/src/test/guards/uiChange.guard.test.ts。只用 node 內建：public-push.sh 與合併閘門在沒有 npm ci 的地方呼叫它。
//
// 三種結果：
//   none     沒動到畫面（測試、型別、後端、文件、只算資料的 .ts）。
//   screens  動到某些畫面：PR 說明的「## 畫面」列出 packages/frontend/e2e/screens/ 底下的操作腳本，CI 用改前（分叉點）與改後的建置各跑一次。
//   global   動到影響全部畫面的樣式（設計 token、全域 CSS、字型）：CI 改跑外觀普查的聯絡表（畫面×寬度×主題），不必寫腳本。
//
// 命令列：
//   node scripts/uiChangeLib.mjs kind [base] [head]   印 {"kind","global":[…],"screens":[…]}；base 預設 origin/main 的分叉點，head 預設 HEAD
//   node scripts/uiChangeLib.mjs carry <ref> [branch] [--prs <json 檔>]
//                                                     public-push.sh 用：<ref> 帶著哪些 PR（分支自己的 PR；車班就是 head 在 <ref> 裡、
//                                                     還不在 main 的每一張開著的 PR），每張印「畫面要求：」「畫面腳本：」「畫面不變：」行
//                                                     （--prs：不問 GitHub，讀這份 [{number, createdAt, body, head}]；測試用）
//   node scripts/uiChangeLib.mjs plan [base]          CI 用：印要跑什麼（JSON）；有該擋的就以 1 結束。讀提交訊息裡帶來的行，
//                                                     沒有就把 PR_BODY／PR_CREATED_AT 當成一張 PR
//   node scripts/uiChangeLib.mjs seen                 stdin 的審查留言 → 「畫面已看：」逐點都寫了通過才以 0 結束
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isTestPath } from "./changesLib.mjs";
import { phraseReasons } from "./prLines.mjs";

export const SCREENS_HEADING = "## 畫面";
export const SCREENS_DIR = "packages/frontend/e2e/screens/";
/** 「畫面」那一段寫這個詞＝改的是全域樣式，證據是聯絡表。 */
export const CONTACT_SHEET_WORD = "聯絡表";
/** 每一步改前改後都一模一樣時，寫一行「畫面不變：<原因>」放行（和「文件不需要更新：」同一種讀法，scripts/prLines.mjs）。 */
export const UNCHANGED_PHRASE = "畫面不變";
/** 公開庫沒有 PR 說明：public-push.sh 把每張 PR 的要求與「## 畫面」列的腳本寫成提交訊息裡的這幾種行（都帶 PR 號碼，車班裡逐張判斷）：
 *   畫面要求：#2545 新 screens        這張 PR 自己的改動算哪一種；「新」＝SCREENS_REQUIRED_FROM 起開的，要附腳本；「舊」＝不回頭要求
 *   畫面腳本：#2545 packages/frontend/e2e/screens/searchNotes.mjs
 *   畫面不變：#2545 <原因> */
export const CARRIED_SCRIPT_PHRASE = "畫面腳本";
export const CARRIED_REQUIRED_PHRASE = "畫面要求";
/** 合併前，審查者看過 CI 的改前改後圖，逐點寫通過或不通過。 */
export const SEEN_PHRASE = "畫面已看";
/** 從這天（含）開的 PR 才要求；之前開的不回頭補（和驗收卡的 CARD_REQUIRED_FROM 同一種做法）。 */
export const SCREENS_REQUIRED_FROM = "2026-12-10";
export const screensRequired = (createdAt) => typeof createdAt === "string" && createdAt.slice(0, 10) >= SCREENS_REQUIRED_FROM;

/** 影響每一個畫面的樣式：設計 token、主題、全域 CSS、字型。 */
const GLOBAL_STYLE = /^packages\/frontend\/src\/styles\/(tokens|theme-tokens|global|fonts|fonts-noto|input-font|site-tokens|site-utilities)\.css$/;
/** 畫得出東西的檔：前端與網站的元件和樣式；網站套件裡產生樣式的幾個 .ts。 */
const SCREEN_FILE = [
  /^packages\/frontend\/src\/.+\.(tsx|css)$/,
  /^packages\/site\/src\/.+\.(tsx|css|astro)$/,
  /^packages\/site\/src\/(css|style|look|palette|widgets|presets|patterns|boxes|rows|designV3)\.ts$/,
];
/** 前端的 .ts 只有「會畫」的才算：用 React（hook、元件工具；只匯入型別的不算）或直接寫 DOM 的樣式與內容。
 *  只算資料、只打 API 的不算；lib/data（讀寫伺服器的那一層，見 AGENTS.md）整個不算，它的 hook 只交出資料。 */
const RENDERING_TS = /^import\s+(?!type\b)[^;]*from\s+["']react(-dom)?(\/[^"']*)?["']|\bcreateElement\(|\.innerHTML\s*=|\.style\.(setProperty|cssText)\b|\bclassList\.(add|remove|toggle)\(/m;
const DATA_LAYER = /^packages\/frontend\/src\/lib\/data\//;
const TEST_DIR = /(^|\/)(test|tests|__tests__|__snapshots__|__mocks__)\//;

/**
 * 一個路徑算哪一種：'global'、'screen' 或 null。readText(path) 給這個檔改後的內容（刪掉的檔回 null）；只有前端的 .ts 會讀。
 *   uiKindOf("packages/frontend/src/styles/tokens.css") → "global"
 *   uiKindOf("packages/frontend/src/components/ui/Button.tsx") → "screen"
 *   uiKindOf("packages/frontend/src/lib/data/notes.ts", () => "export const x = 1") → null
 */
export function uiKindOf(path, readText = () => null) {
  if (isTestPath(path) || TEST_DIR.test(path)) return null;
  if (GLOBAL_STYLE.test(path)) return "global";
  if (SCREEN_FILE.some((re) => re.test(path))) return "screen";
  if (/^packages\/frontend\/src\/.+\.ts$/.test(path) && !DATA_LAYER.test(path)) return RENDERING_TS.test(readText(path) ?? "") ? "screen" : null;
  return null;
}

/** 改到的路徑 → { kind, global, screens }。有任何全域樣式就是 global（聯絡表涵蓋全部畫面）。 */
export function uiChange(paths, readText) {
  const global = [], screens = [];
  for (const p of paths) {
    const kind = uiKindOf(p, readText);
    if (kind === "global") global.push(p);
    else if (kind === "screen") screens.push(p);
  }
  return { kind: global.length ? "global" : screens.length ? "screens" : "none", global, screens };
}

/** 一個路徑是不是作者的操作腳本：screens/ 底下第一層的 .mjs（tool/ 底下是工具與它的自我測試）。 */
export const isScreenScript = (p) => p.startsWith(SCREENS_DIR) && /^[\w-]+\.mjs$/.test(p.slice(SCREENS_DIR.length));

/** PR 說明的「## 畫面」那一段 → { found, scripts, contactSheet }。那一段到下一個 # 或 ## 標題為止；路徑可以加反引號或寫成清單。 */
export function readScreensSection(body) {
  const text = (body ?? "").replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "");
  const start = text.search(/^## 畫面[ \t]*$/m);
  if (start < 0) return { found: false, scripts: [], contactSheet: false };
  const rest = text.slice(start + SCREENS_HEADING.length);
  const end = rest.search(/^#{1,2} /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  const scripts = [...new Set([...section.matchAll(/packages\/frontend\/e2e\/screens\/[\w./-]+\.mjs/g)].map((m) => m[0]))];
  return { found: true, scripts, contactSheet: section.includes(CONTACT_SHEET_WORD) };
}

/**
 * 驗收卡的「畫面」那一半缺了什麼（空陣列＝夠了）。
 *   change：uiChange 的結果；exists(path)：檔案在這個分支裡嗎。
 * 動到畫面（screens）：「## 畫面」要列至少一個 screens/ 底下存在的腳本。動到全域樣式（global）：那一段要在，寫「聯絡表」或列腳本。
 */
export function screensProblems(body, change, exists) {
  if (change.kind === "none") return [];
  const files = (list) => `${list.slice(0, 3).join("、")}${list.length > 3 ? `…共 ${list.length} 個` : ""}`;
  const section = readScreensSection(body);
  const how = `寫法見 ${SCREENS_DIR}README.md`;
  if (!section.found) {
    return change.kind === "global"
      ? [`動到全域樣式（${files(change.global)}），PR 說明要有「${SCREENS_HEADING}」一段寫「${CONTACT_SHEET_WORD}」（CI 會跑改前改後的聯絡表）；${how}`]
      : [`動到畫面（${files(change.screens)}），PR 說明要有「${SCREENS_HEADING}」一段，列出操作那個畫面的腳本（${SCREENS_DIR}<名字>.mjs）；${how}`];
  }
  const problems = [];
  for (const s of section.scripts) {
    if (!isScreenScript(s)) problems.push(`「${SCREENS_HEADING}」列的 ${s} 不是操作腳本（要在 ${SCREENS_DIR} 第一層）`);
    else if (!exists(s)) problems.push(`「${SCREENS_HEADING}」列的腳本不存在：${s}`);
  }
  if (change.kind === "screens" && section.scripts.length === 0) problems.push(`「${SCREENS_HEADING}」沒有列任何腳本（動到 ${files(change.screens)}）；${how}`);
  if (change.kind === "global" && section.scripts.length === 0 && !section.contactSheet) problems.push(`動到全域樣式，「${SCREENS_HEADING}」要寫「${CONTACT_SHEET_WORD}」或列腳本`);
  return problems;
}

/**
 * public-push.sh 帶進公開提交訊息的行。prs：[{ number, createdAt, body, kind }]，kind 是那張 PR 自己的改動（uiChange 的 kind）。
 *   carryLines([{ number: 7, createdAt: "2026-12-10T…", body: "## 畫面\n- packages/frontend/e2e/screens/a.mjs", kind: "screens" }])
 *   → ["畫面要求：#7 新 screens", "畫面腳本：#7 packages/frontend/e2e/screens/a.mjs"]
 */
export function carryLines(prs) {
  return prs.flatMap((pr) => [
    `${CARRIED_REQUIRED_PHRASE}：#${pr.number} ${screensRequired(pr.createdAt) ? "新" : "舊"} ${pr.kind}`,
    ...readScreensSection(pr.body).scripts.map((path) => `${CARRIED_SCRIPT_PHRASE}：#${pr.number} ${path}`),
    ...phraseReasons([pr.body], UNCHANGED_PHRASE).slice(0, 1).map((reason) => `${UNCHANGED_PHRASE}：#${pr.number} ${reason}`),
  ]);
}

/**
 * CI 要做什麼。每張 PR 一組 { pr, required, kind, scripts, unchanged }：
 *   提交訊息裡有「畫面要求：#N …」（public-push.sh 帶來的，車班有好幾張）就照它們分組；
 *   沒有就把 PR 說明（PR_BODY）當成一張，kind 是整個分支的改動，PR_CREATED_AT 決定新舊（沒有時間＝新，要附）。
 * 回傳 { kind, scripts（所有組的聯集）, groups, problems }：kind 是 global（有一張新的改了全域樣式：跑聯絡表）、screens 或 none。
 * 擋：新的、改到畫面的那一張沒附腳本；列的腳本不存在。舊的那張改到的不算「沒附腳本」。
 */
export function screensPlan({ body = "", createdAt, messages = [], change, exists }) {
  const texts = messages.join("\n").replace(/\r/g, "");
  const tagged = (phrase) => [...texts.matchAll(new RegExp(`^[ \\t]*${phrase}：[ \\t]*#(\\d+)[ \\t]+(\\S.*)$`, "gm"))].map((m) => ({ pr: `#${m[1]}`, rest: m[2].trim() }));
  let groups = tagged(CARRIED_REQUIRED_PHRASE).map(({ pr, rest }) => {
    const [age, kind = "none"] = rest.split(/\s+/);
    return { pr, required: age === "新", kind, scripts: [], unchanged: null };
  });
  if (groups.length) {
    const byPr = new Map(groups.map((g) => [g.pr, g]));
    for (const { pr, rest } of tagged(CARRIED_SCRIPT_PHRASE)) if (byPr.has(pr) && !byPr.get(pr).scripts.includes(rest)) byPr.get(pr).scripts.push(rest);
    for (const { pr, rest } of tagged(UNCHANGED_PHRASE)) if (byPr.has(pr)) byPr.get(pr).unchanged ??= rest;
  } else {
    groups = [{ pr: "這張 PR", required: createdAt ? screensRequired(createdAt) : true, kind: change.kind, scripts: readScreensSection(body).scripts, unchanged: unchangedReason([body]) }];
  }
  const problems = [];
  for (const g of groups) {
    for (const s of g.scripts) if (!isScreenScript(s) || !exists(s)) problems.push(`${g.pr} 列的不是存在的操作腳本：${s}`);
    if (g.required && g.kind === "screens" && g.scripts.length === 0) {
      problems.push(`${g.pr} 動到畫面，但沒有操作腳本（PR 說明的「${SCREENS_HEADING}」沒有列；寫法見 ${SCREENS_DIR}README.md）`);
    }
  }
  const kind = groups.some((g) => g.required && g.kind === "global") ? "global" : groups.some((g) => g.kind !== "none" || g.scripts.length) ? "screens" : "none";
  return { kind, scripts: [...new Set(groups.flatMap((g) => g.scripts))], groups, problems };
}

/** 「畫面不變：<原因>」的原因（PR 說明或提交訊息）；沒寫回 null。 */
export const unchangedReason = (texts) => phraseReasons(texts, UNCHANGED_PHRASE)[0] ?? null;

/**
 * 審查留言的「畫面已看：」逐點判斷（空陣列＝可以合併）。一點一行（清單符號開頭），或同一行用「；」分開；每點要寫「通過」或「不通過」，
 * 有一點不通過就不能合併。
 *   seenProblems("畫面已看：\n- 手機寬度：設定頁深色切換正常，通過\n- 桌面：通過") → []
 */
export function seenProblems(text) {
  const lines = (text ?? "").replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => new RegExp(`^[ \\t]*${SEEN_PHRASE}：`).test(l));
  if (at < 0) return [`沒有「${SEEN_PHRASE}：」：改畫面的 PR 要有人看過 CI 的改前改後圖，逐點寫通過或不通過`];
  const points = lines[at].replace(new RegExp(`^[ \\t]*${SEEN_PHRASE}：`), "").split(/[；;]/).map((s) => s.trim()).filter(Boolean);
  for (const l of lines.slice(at + 1)) {
    const m = l.match(/^[ \t]*(?:[-*•]|\d+[.)、])[ \t]+(.*\S)/);
    if (!m) break;
    points.push(m[1]);
  }
  if (points.length === 0) return [`「${SEEN_PHRASE}：」底下沒有逐點的結果（每點一行，寫通過或不通過）`];
  const problems = [];
  for (const p of points) {
    if (p.includes("不通過")) problems.push(`畫面有一點不通過：${p}`);
    else if (!p.includes("通過")) problems.push(`「${SEEN_PHRASE}」這一點沒寫通過或不通過：${p}`);
  }
  return problems;
}

// ---- 命令列 ----
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"] });
const readStdin = () => readFileSync(0, "utf8");

/** base...head 改到的路徑（刪掉的也算：拿掉一個元件也改了畫面）與讀改後內容的函式。 */
export function changeBetween(base, head = "HEAD") {
  const paths = git(["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", `${base}...${head}`]).split("\n").filter(Boolean);
  const readText = (p) => { try { return git(["show", `${head}:${p}`]); } catch { return null; } };
  return uiChange(paths, readText);
}

const REPO = "oandy-rgb/Onden";
const ghJson = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }));
const isAncestor = (a, b) => { try { git(["merge-base", "--is-ancestor", a, b]); return true; } catch { return false; } };

/**
 * <ref> 帶著哪些 PR，每張加上它自己的改動算哪一種（它的 head 對 main 的分叉點）。branch 有自己開著的 PR 就只算那一張；
 * 沒有（車班）就是 head 在 <ref> 裡、還不在 origin/main 的每一張開著的 PR（車班合進來的是 PR 的分支，合併訊息沒有 PR 號碼，所以用 head 認）。
 * given：測試給的 [{ number, createdAt, body, head }]，不問 GitHub。只讀 GitHub 的 REST（gh api）。
 */
export function carriedPrs(ref, branch, given = null) {
  let prs = given;
  if (!prs) {
    const toPr = (p) => ({ number: p.number, createdAt: p.created_at, body: p.body ?? "", head: p.head.sha });
    const own = branch ? ghJson(`repos/${REPO}/pulls?state=open&head=${REPO.split("/")[0]}:${branch}`).map(toPr) : [];
    if (own.length) prs = own;
    else {
      prs = [];
      for (let page = 1; ; page++) {
        const batch = ghJson(`repos/${REPO}/pulls?state=open&per_page=100&page=${page}`);
        prs.push(...batch.map(toPr));
        if (batch.length < 100) break;
      }
    }
  }
  const sha = git(["rev-parse", ref]).trim();
  return prs
    .filter((p) => isAncestor(p.head, sha) && !isAncestor(p.head, "origin/main"))
    .map((p) => ({ ...p, kind: changeBetween("origin/main", p.head).kind }));
}

function main(argv, env) {
  const [command, ...rest] = argv;
  const defaultBase = () => git(["merge-base", "origin/main", "HEAD"]).trim();
  if (command === "kind") {
    console.log(JSON.stringify(changeBetween(rest[0] ?? defaultBase(), rest[1] ?? "HEAD")));
    return 0;
  }
  if (command === "plan") {
    const base = rest[0] ?? defaultBase();
    const messages = git(["log", "--format=%B%x00", `${base}..HEAD`]).split("\0");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const plan = screensPlan({ body: env.PR_BODY ?? "", createdAt: env.PR_CREATED_AT || undefined, messages, change: changeBetween(base), exists: (p) => existsSync(join(root, p)) });
    console.log(JSON.stringify(plan));
    return plan.problems.length ? 1 : 0;
  }
  if (command === "carry") {
    const [ref, branch] = rest.filter((a, i) => !a.startsWith("--") && rest[i - 1] !== "--prs");
    const file = rest.includes("--prs") ? rest[rest.indexOf("--prs") + 1] : null;
    for (const line of carryLines(carriedPrs(ref, branch, file ? JSON.parse(readFileSync(file, "utf8")) : null))) console.log(line);
    return 0;
  }
  if (command === "seen") {
    const problems = seenProblems(readStdin());
    if (problems.length) { console.error(problems.join("\n")); return 1; }
    return 0;
  }
  console.error("usage: uiChangeLib.mjs kind [base] [head] | carry <ref> [branch] [--prs <json>] | plan [base] | seen < comment");
  return 2;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) process.exit(main(process.argv.slice(2), process.env));
