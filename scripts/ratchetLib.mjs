// 基準檔與例外清單「只准減少」的比對邏輯；CLI 是 scripts/ratchet.mjs，
// 測試是 packages/markdown/src/test/guards/ratchet.guard.test.ts。
// 把工作樹和 `git merge-base HEAD origin/main` 那一版比較：
//   失敗：既有鍵的計數變大、既有規則（群組）下多了鍵、例外清單多了項目
//   允許：整組新規則（新的頂層鍵／新的 `// ratchet:list` 標籤）、刪除、改理由文字
//   JSON 檔頂層的純量屬於 `(根)` 這一組；根是物件時這組一定在（清空成 `{}` 也是，見 jsonGroups），所以多一個頂層數值算新增項目；
//   只有鍵是 `about`／`說明`／`//` 的說明字串不算項目
//   格式錯誤（逃生門也不放行）：基準裡原本是數字的值換成了不是有限數字的值（jsonTypeChanges）、JSON 解析不了、根不是物件或陣列
//   KEYED_ROOT 的檔（`{ 匯入者: [目標] }`）頂層每個鍵本身就是一筆例外，多一個鍵算新增項目
// 逃生門：merge-base..HEAD 的任一 commit 訊息有 `ratchet-override: <原因>` 這一行，而且同一行附擁有者同意的連結（overrideLines）。
//
// TS 例外清單的標記格式（選它而不是搬到 JSON 的理由見 PR 說明）：
//   // ratchet:list <標籤>        ← 標籤在同一個檔內唯一
//   const FOO: Record<string, string> = { "a.ts": "原因", ... };   // 或 `prop: [...]` / `prop: {...}`
// 標記下一行的 `=`（或沒有 `=` 時的 `:`）之後的字面值就是清單：物件取頂層鍵，陣列取元素；
// 條目有 `count: N` 或 `"鍵": N` 時，N 是計數（只准減）。
//
// ASVS 對照表（docs/security/asvs-l2.json）：狀態是 gap、not-applicable、manual 的項目編號各是一份清單（asvsStatusGroups），
// 任何一份多了項目都要 override（把 gap 改成「不適用」或「人工」不能當成修好）。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const JSON_FILES = [
  /^scripts\/[^/]*baseline[^/]*\.json$/,
  /^packages\/[^/]+\/eslint-rules\/[^/]*(allowlist|exceptions)[^/]*\.json$/,
  /^packages\/[^/]+\/src\/test\/guards\/[^/]*baseline[^/]*\.json$/,
  /^packages\/frontend\/e2e\/layout-audit\/baseline\.json$/,
  /^packages\/frontend\/e2e\/[^/]*baseline[^/]*\.json$/,
  /^bench-budgets\.json$/,
];
// TS 例外清單：所有 guards（含 guards/allowlist/）、a11y 基準，以及擁有標記的掃描測試。
export const TS_FILES = /^packages\/[^/]+\/src\/test\/guards\/(?:allowlist\/)?[^/]+\.ts$/;
export const TS_FILES_EXTRA = [
  "packages/frontend/src/test/a11y/baseline.ts",
  "packages/backend/src/test/helpers/sweepWriteBodies.ts",
  "packages/backend/src/test/helpers/pgliteSkipList.ts",
  "packages/backend/src/test/helpers/stampedEndingExceptions.ts",
  "packages/backend/src/test/crossWorkspaceReadSweep.integration.test.ts",
  "packages/backend/src/test/crossWorkspaceWriteSweep.integration.test.ts",
];
const isTsFile = (f) => TS_FILES.test(f) || TS_FILES_EXTRA.includes(f);
export const ASVS_MAP = "docs/security/asvs-l2.json";

/** The statuses whose id lists only shrink. "guarded" may grow: that is the work being done. */
const ASVS_SHRINK_ONLY = ["gap", "not-applicable", "manual"];

/**
 * The ASVS map's ids per shrink-only status, one group each (`<file>::gap`, `<file>::not-applicable`, `<file>::manual`).
 * A requirement newly marked with one of them is a new item, so it needs the owner's ratchet-override: marking a gap
 * "not applicable" or "manual" is not closing it. Turning one into "guarded" is a deletion. A map that does not parse
 * throws: the ratchet must not pass by reading nothing.
 *   asvsStatusGroups(ASVS_MAP, '{"requirements":[{"id":"V1.1.1","status":"gap"}]}')
 *     → Map { "…::gap" → Map { "V1.1.1" → 1 }, "…::not-applicable" → Map {}, "…::manual" → Map {} }
 */
export function asvsStatusGroups(file, text) {
  let map;
  try { map = JSON.parse(text); } catch (e) { throw new Error(`${file} 不是有效的 JSON，無法比對只准減少的清單：${e.message}`); }
  if (!Array.isArray(map?.requirements)) throw new Error(`${file} 沒有 requirements 陣列，無法比對只准減少的清單`);
  return new Map(ASVS_SHRINK_ONLY.map((status) => [`${file}::${status}`, new Map(map.requirements.filter((r) => r?.status === status).map((r) => [String(r.id), 1]))]));
}
export const MARKER = /\/\/\s*ratchet:list\s+(\S+)/;

/** 一個條目：群組（一份清單或一條規則）、鍵、計數（沒有計數就是 1）。 */
const entry = (groups, group, key, n) => {
  if (!groups.has(group)) groups.set(group, new Map());
  groups.get(group).set(key, n);
};

function flattenJson(value, path, out) {
  if (Array.isArray(value)) value.forEach((v) => (typeof v === "object" && v !== null ? flattenJson(v, [...path, JSON.stringify(v)], out) : out.push([[...path, String(v)], 1])));
  else if (typeof value === "object" && value !== null) for (const [k, v] of Object.entries(value)) flattenJson(v, [...path, k], out);
  else out.push([path, typeof value === "number" ? value : 1]);
}

/** 頂層每個鍵本身就是一筆例外的 JSON 檔（`{ 匯入者: [目標] }`）：新的鍵不是整組新規則，是多一筆例外。 */
export const KEYED_ROOT = [/^packages\/[^/]+\/eslint-rules\/module-entry-allowlist\.json$/];

/** 頂層這些鍵的字串值是說明文字，不是項目。 */
const DESCRIPTION_KEYS = ["about", "說明", "//"];

/**
 * 一份 JSON 基準檔的群組：頂層是物件的鍵各自一組（`檔名::鍵`），頂層的純量放在 `檔名::(根)` 這一組（數值是計數，
 * 其他值算 1）。根是物件時 `(根)` 一定在，空檔 `{}` 也是：基準清空之後這組照樣比，下一張 PR 再加一筆會算新增項目，
 * 不會被當成整組新規則放行。鍵是 about／說明／`//` 的字串是說明，不算項目。KEYED_ROOT 的檔頂層的鍵也進 `(根)`。
 * 解析不了、或根不是物件也不是陣列（`null`、純量）的檔推進 `problems`，回空的群組：比不出來，不能當成全部刪除。
 * 計數換了型別（`2` → `"9"`）在這裡看不出來，由 jsonTypeChanges 比兩版。
 *   jsonGroups("x.json", "{}") → Map { "x.json::(根)" → Map {} }
 *   jsonGroups("x.json", '{ "about": "…", "a.ts": 2 }') → Map { "x.json::(根)" → Map { "a.ts" → 2 } }
 *   jsonGroups("x.json", "null", problems) → Map {}，problems 多一條
 */
export function jsonGroups(file, text, problems = []) {
  const groups = new Map();
  let root;
  try { root = JSON.parse(text); } catch { problems.push(`${file}：不是合法的 JSON，無法比對`); return groups; }
  if (typeof root !== "object" || root === null) { problems.push(`${file}：根是 ${JSON.stringify(root)}，不是物件或陣列，無法比對`); return groups; }
  if (!Array.isArray(root)) groups.set(`${file}::(根)`, new Map());
  const keyedRoot = KEYED_ROOT.some((re) => re.test(file));
  for (const [top, value] of Object.entries(root)) {
    if (typeof value !== "object" || value === null) {
      if (typeof value === "string" && DESCRIPTION_KEYS.includes(top)) continue;
      entry(groups, `${file}::(根)`, top, typeof value === "number" ? value : 1);
      continue;
    }
    if (keyedRoot) entry(groups, `${file}::(根)`, top, 1);
    groups.set(`${file}::${top}`, new Map());
    const leaves = [];
    flattenJson(value, [], leaves);
    for (const [path, n] of leaves) entry(groups, `${file}::${top}`, path.join(" › "), n);
  }
  return groups;
}

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 兩版同一份 JSON 基準檔之間，原本是數字、現在不是有限數字的值（每一層的物件屬性都看）。計數一旦寫成 `"1e9"`、
 * `"Infinity"`、`"9"`、`true` 或 `null`，群組只看得到「降成 1」，讀基準的程式卻會自動轉型，之後怎麼增加都比不出來，
 * 所以這是格式錯誤，不是減少。路徑不見了是刪除、新的路徑由 compareGroups 算新增項目；原本就是字串的值（`"viewport": "1100"`）
 * 換成別的值照舊放行；陣列的元素以內容為鍵，改了就是新項目，不在這裡看。任一版解析不了時回空（jsonGroups 會報）。
 *   jsonTypeChanges("x.json", '{ "r": { "a.ts": 2 } }', '{ "r": { "a.ts": "9" } }') → ['x.json｜r › a.ts：原本是數字 2，現在是 "9"；…']
 */
export function jsonTypeChanges(file, baseText, headText) {
  let base, head;
  try { base = JSON.parse(baseText); head = JSON.parse(headText); } catch { return []; }
  const out = [];
  const walk = (before, after, path) => {
    if (!isRecord(before) || !isRecord(after)) return;
    for (const [key, was] of Object.entries(before)) {
      if (!Object.hasOwn(after, key)) continue;
      const now = after[key];
      const at = [...path, key];
      if (typeof was !== "number") { walk(was, now, at); continue; }
      if (typeof now !== "number" || !Number.isFinite(now)) {
        out.push(`${file}｜${at.join(" › ")}：原本是數字 ${was}，現在是 ${JSON.stringify(now)}；計數要寫成有限的數字。要放設定值或說明，請放進巢狀物件，或在 ratchetLib.mjs 的 DESCRIPTION_KEYS 加一個鍵（要審）`);
      }
    }
  };
  walk(base, head, []);
  return out;
}

/** `text` 從 `start` 開始的字面值（[...] 或 {...}）的頂層條目原文；字串、樣板字串與註解不算括號。 */
function topLevelEntries(text, start) {
  const open = text.slice(start).search(/[[{]/);
  if (open < 0) return [];
  let i = start + open;
  const out = [];
  let depth = 0;
  let current = "";
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2) + 1; if (i === 0) break; continue; }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      if (depth >= 1) current += text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === "[" || c === "{" || c === "(") { depth++; if (depth > 1) current += c; continue; }
    if (c === "]" || c === "}" || c === ")") {
      depth--;
      if (depth === 0) { if (current.trim()) out.push(current.trim()); return out; }
      current += c;
      continue;
    }
    if (c === "," && depth === 1) { if (current.trim()) out.push(current.trim()); current = ""; continue; }
    if (depth >= 1) current += c;
  }
  return out;
}

function entryKeyAndCount(raw) {
  const quoted = raw.match(/^(["'`])((?:\\.|(?!\1).)*)\1/s);
  const key = quoted ? quoted[2] : raw.match(/^(?:\.\.\.)?[\w$.[\]]+/)?.[0] ?? raw.slice(0, 40);
  const count = raw.match(/\bcount:\s*(\d+)/) ?? raw.match(/^(?:"[^"]*"|'[^']*'|[\w$]+)\s*:\s*(\d+)\s*$/);
  return [key, count ? Number(count[1]) : 1];
}

export function tsGroups(file, text) {
  const groups = new Map();
  const lines = text.split("\n");
  let offset = 0;
  const starts = lines.map((l) => { const s = offset; offset += l.length + 1; return s; });
  lines.forEach((line, idx) => {
    const marker = line.match(MARKER);
    if (!marker) return;
    const next = lines[idx + 1] ?? "";
    const eq = next.search(/[^=!<>]=(?![=>])/);
    const colon = next.indexOf(":");
    const from = eq >= 0 ? starts[idx + 1] + eq + 2 : colon >= 0 ? starts[idx + 1] + colon + 1 : starts[idx + 1];
    const group = `${file}#${marker[1]}`;
    groups.set(group, new Map());
    for (const raw of topLevelEntries(text, from)) {
      const [key, n] = entryKeyAndCount(raw);
      entry(groups, group, key, n);
    }
  });
  return groups;
}

/** 比對兩份群組表；回傳逐條的錯誤文字。新群組與刪除都放行。 */
export function compareGroups(base, current, headText = () => null) {
  const errors = [];
  for (const group of base.keys()) {
    // 標記被拿掉但清單（以標籤為名的常數）還在，等於把例外藏起來：刪掉整份清單才算減少。
    const [file, label] = group.split("#");
    if (label && !current.has(group) && new RegExp(`\\b${label.replace(/[^\w$]/g, "\\$&")}\\b`).test(headText(file) ?? "")) errors.push(`${group}：標記 // ratchet:list ${label} 不見了，但清單還在`);
  }
  for (const [group, items] of current) {
    const before = base.get(group);
    if (!before) continue;
    for (const [key, n] of items) {
      if (!before.has(key)) errors.push(`${group}｜${key}：新增項目（原本沒有，現在 ${n}）`);
      else if (n > before.get(key)) errors.push(`${group}｜${key}：計數變大（原本 ${before.get(key)}，現在 ${n}）`);
    }
  }
  return errors;
}

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const tryGit = (cwd, args) => { try { return git(cwd, args).trim(); } catch { return null; } };

/** 找合併基準；淺 clone 先補歷史，做不到回 `{ fail }` 並說明怎麼補（找不到基準時不能當作通過：2026-11 之前這裡回 ok，守門在 CI 淺 clone 上整個不比）。 */
export function resolveBase(cwd, mainRef = "origin/main") {
  const remote = mainRef.includes("/") ? mainRef.split("/")[0] : null;
  const branch = mainRef.includes("/") ? mainRef.split("/").slice(1).join("/") : mainRef;
  if (tryGit(cwd, ["rev-parse", "--verify", "--quiet", mainRef]) === null && remote) tryGit(cwd, ["fetch", remote, branch]);
  if (tryGit(cwd, ["rev-parse", "--verify", "--quiet", mainRef]) === null) return { fail: `找不到 ${mainRef}，無法比對，所以不算通過：先 \`git fetch origin main\`（淺 clone 用 \`--unshallow\`；CI 的 guard job 用 fetch-depth 0）` };
  let base = tryGit(cwd, ["merge-base", "HEAD", mainRef]);
  const shallow = () => tryGit(cwd, ["rev-parse", "--is-shallow-repository"]) === "true";
  for (const deepen of ["--deepen=200", "--deepen=2000", "--unshallow"]) {
    if (base || !shallow() || !remote) break;
    tryGit(cwd, ["fetch", remote, deepen]);
    base = tryGit(cwd, ["merge-base", "HEAD", mainRef]);
  }
  return base ? { base } : { fail: `${mainRef} 與 HEAD 沒有共同祖先（歷史不完整），無法比對，所以不算通過：先 \`git fetch --unshallow origin main\`` };
}

/** 一個版本（`base` 為 commit，否則為工作樹）的所有群組與每份 JSON 基準檔的原文；JSON 的格式錯誤推進 `problems`。 */
function collect(cwd, base, problems = []) {
  const names = base
    ? git(cwd, ["ls-tree", "-r", "--name-only", base]).split("\n")
    : git(cwd, ["ls-files", "-co", "--exclude-standard"]).split("\n");
  const read = (f) => { try { return base ? git(cwd, ["show", `${base}:${f}`]) : readFileSync(join(cwd, f), "utf8"); } catch { return null; } };
  const groups = new Map();
  const jsonTexts = new Map();
  for (const f of new Set(names)) {
    const isJson = JSON_FILES.some((re) => re.test(f));
    const isAsvs = f === ASVS_MAP;
    if (!isJson && !isAsvs && !isTsFile(f)) continue;
    const text = read(f);
    if (text === null || (!isJson && !isAsvs && !text.includes("ratchet:list"))) continue;
    if (isJson) jsonTexts.set(f, text);
    let found;
    // The ASVS map has its own reader, which throws on a map it cannot read: that is a format problem like a broken baseline.
    if (isAsvs) { try { found = asvsStatusGroups(f, text); } catch (e) { problems.push(e.message); found = new Map(); } }
    else found = isJson ? jsonGroups(f, text, problems) : tsGroups(f, text);
    for (const [g, items] of found) groups.set(g, items);
  }
  return { groups, jsonTexts };
}

export const OVERRIDE = /^ratchet-override:\s*\S+/im;

/**
 * 擁有者同意的連結：本 repo 的 issue 或 PR 留言（`…/(issues|pull)/<n>#issuecomment-<id>`），或一張 issue（`…/issues/<n>`）。
 * PR 本身（沒有留言錨點）不算：PR 說明是開 PR 的工作階段寫的。
 */
export const OWNER_CONSENT_LINK = /https:\/\/github\.com\/oandy-rgb\/Onden\/(?:(?:issues|pull)\/\d+#issuecomment-\d+|issues\/\d+)(?![\w/#-])/i;

/**
 * commit 訊息裡的 `ratchet-override:` 行，分成附了擁有者同意連結的（放行）和沒附的。ratchet.mjs 與 audit.mjs 的放寬都走這裡。
 * 限制：機器分不出連結裡的留言是不是擁有者本人寫的（所有工作階段都用同一個 GitHub 帳號），所以連結是讓審查員有東西可以點開核對，
 * 不是證明。
 *   overrideLines("x\n\nratchet-override: 擁有者同意 https://github.com/oandy-rgb/Onden/issues/12#issuecomment-34")
 *     → { linked: ["ratchet-override: 擁有者同意 https://…"], unlinked: [] }
 *   overrideLines("ratchet-override: 依擁有者排程指示") → { linked: [], unlinked: ["ratchet-override: 依擁有者排程指示"] }
 */
export function overrideLines(messages) {
  const lines = messages.split("\n").map((l) => l.trim()).filter((l) => OVERRIDE.test(l));
  return { linked: lines.filter((l) => OWNER_CONSENT_LINK.test(l)), unlinked: lines.filter((l) => !OWNER_CONSENT_LINK.test(l)) };
}

export const OVERRIDE_NEEDS_LINK = "放寬基準要附擁有者同意的連結：在 `ratchet-override: <原因>` 同一行貼擁有者說同意的那則留言（https://github.com/oandy-rgb/Onden/issues/<n>#issuecomment-<id>，或 pull/<n>#issuecomment-<id>、issues/<n>）。機器分不出留言是不是擁有者本人寫的，審查員要點開核對";

/** `{ ok, errors, notes }`；`mainRef` 預設 origin/main。 */
export function runRatchet({ cwd = process.cwd(), mainRef = "origin/main" } = {}) {
  const resolved = resolveBase(cwd, mainRef);
  if (resolved.fail) return { ok: false, errors: [resolved.fail], notes: [] };
  const problems = [];
  const before = collect(cwd, resolved.base);
  const now = collect(cwd, null, problems);
  for (const [f, text] of now.jsonTexts) if (before.jsonTexts.has(f)) problems.push(...jsonTypeChanges(f, before.jsonTexts.get(f), text));
  const errors = compareGroups(before.groups, now.groups, (f) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return null; } });
  // 格式錯誤不是放寬，是比不出來：逃生門不放行。
  if (problems.length > 0) return { ok: false, errors: [...problems, ...errors], notes: [] };
  if (errors.length === 0) return { ok: true, errors, notes: [] };
  const { linked, unlinked } = overrideLines(tryGit(cwd, ["log", `${resolved.base}..HEAD`, "--format=%B"]) ?? "");
  if (linked.length > 0) return { ok: true, errors: [], notes: [`放行：commit 訊息帶 ${linked[0]}（${errors.length} 條放寬；審查員請點開連結核對是擁有者本人同意）`, ...errors] };
  if (unlinked.length > 0) return { ok: false, errors: [...errors, `${OVERRIDE_NEEDS_LINK}（沒有連結的：${unlinked.join("；")}）`], notes: [] };
  return { ok: false, errors, notes: [] };
}
