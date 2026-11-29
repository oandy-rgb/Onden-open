// OWASP ASVS as an acceptance gate (owner 2026-11-28: 「OWASP ASVS 拿來當事前驗收，寫成守門」). Two files in docs/security/:
//   asvs-requirements.json  the pinned standard: every requirement id with its level, the release file's sha256 and
//                           where the official text lives. Ids and levels only: the requirement text is CC BY-SA and
//                           stays at OWASP. Written by scripts/asvsSource.mjs from the release file, never by hand.
//   asvs-l2.json            our status for every L1/L2 id: guarded (tests that check it), not-applicable (reason),
//                           gap (issue + note), manual (how + lastChecked; only where no machine check is possible).
// Guard: packages/markdown/src/test/guards/asvs.guard.test.ts. The gap, not-applicable and manual ids only shrink:
// scripts/ratchetLib.mjs (asvsStatusGroups) reads them like every other exception list.
import { createHash } from "node:crypto";

/** A manual check older than this many days is red: someone has to look again. */
export const MANUAL_MAX_DAYS = 90;
/** The levels the map covers (L2 includes L1). */
const MAP_LEVELS = new Set([1, 2]);
const STATUSES = new Set(["guarded", "not-applicable", "gap", "manual"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The checksum of a pinned id list, so a hand edit of asvs-requirements.json shows as a mismatch.
 *   requirementsDigest([["V1.1.1", 2], ["V1.1.2", 2]]) → "3f0c…" (sha256 hex of "V1.1.1 2\nV1.1.2 2")
 */
export function requirementsDigest(requirements) {
  return createHash("sha256").update(requirements.map(([id, level]) => `${id} ${level}`).join("\n")).digest("hex");
}

/**
 * The pinned form of an ASVS release's `.flat.json` (`{ requirements: [{ chapter_id, chapter_name, req_id, L }] }`):
 * ids and levels in the release's order, the file's sha256, and the chapter files that hold the official text.
 * The release file is read as data only; nothing in it is run.
 *   pinRelease(text, { version: "5.0.0", tag: "v5.0.0_release", file: "OWASP_…_5.0.0_en.flat.json", url: "https://…" })
 *     → { version: "5.0.0", source: { file, url, sha256 }, text: { base, chapters: { V1: "0x10-V1-Encoding-and-Sanitization.md", … } },
 *         requirementsSha256, requirements: [["V1.1.1", 2], …] }
 */
export function pinRelease(releaseText, { version, tag, file, url }) {
  const rows = JSON.parse(releaseText).requirements;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("the release file has no requirements list");
  const requirements = rows.map((r) => {
    const level = Number(r.L);
    if (!/^V\d+(\.\d+){2}$/.test(String(r.req_id)) || ![1, 2, 3].includes(level)) throw new Error(`unexpected requirement row: ${String(r.req_id)}`);
    return [String(r.req_id), level];
  });
  // The chapter files of the release (5.0/en/0x10-V1-…md): numbered from 0x10 in chapter order, named after the chapter.
  const chapters = {};
  for (const r of rows) {
    const n = Number(String(r.chapter_id).slice(1));
    chapters[r.chapter_id] ??= `0x${9 + n}-${r.chapter_id}-${String(r.chapter_name).trim().replace(/\s+/g, "-")}.md`;
  }
  return {
    version,
    source: { file, url, sha256: createHash("sha256").update(releaseText).digest("hex") },
    text: { base: `https://github.com/OWASP/ASVS/blob/${tag}/${version.split(".")[0]}.0/en/`, chapters },
    requirementsSha256: requirementsDigest(requirements),
    requirements,
  };
}

/**
 * Is the pinned file the release this repo was audited against? `expected` is written into the guard itself, so changing
 * the pinned list (dropping a row, changing a level, recomputing its checksum) turns the guard red until the guard's own
 * line changes too, in review. One line per mismatch (empty = it is that release).
 *   checkPinnedRelease(pinned, { version: "5.0.0", sourceSha256: "8201…", requirementsSha256: "6219…", rows: 345, mapRows: 253 }) → []
 */
export function checkPinnedRelease(pinned, expected) {
  const errors = [];
  const mapRows = pinned.requirements.filter(([, level]) => MAP_LEVELS.has(level)).length;
  if (pinned.version !== expected.version) errors.push(`釘住的標準是 ${pinned.version}，守門寫的是 ${expected.version}`);
  if (pinned.source?.sha256 !== expected.sourceSha256) errors.push(`釘住的發布檔 sha256 是 ${pinned.source?.sha256}，守門寫的是 ${expected.sourceSha256}`);
  if (requirementsDigest(pinned.requirements) !== expected.requirementsSha256) errors.push(`釘住的編號清單算出來的雜湊和守門寫的 ${expected.requirementsSha256} 不同：清單被改過（刪列、改等級），要換版就連守門的這一行一起改`);
  if (pinned.requirements.length !== expected.rows) errors.push(`釘住的清單有 ${pinned.requirements.length} 列，守門寫的是 ${expected.rows}`);
  if (mapRows !== expected.mapRows) errors.push(`釘住的清單有 ${mapRows} 個 L1/L2 項目，守門寫的是 ${expected.mapRows}`);
  return errors;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const text = (v) => typeof v === "string" && v.trim().length > 0;

/**
 * Everything wrong with the map against the pinned standard, one line per problem (empty = fine):
 * every L1/L2 id exactly once with its level, nothing else; each entry has what its status needs; a manual check is
 * at most MANUAL_MAX_DAYS old on `today`; the pinned list still matches its checksum and links every chapter's text.
 *   checkAsvsMap(pinned, map, "2026-11-28") → [] or ["V6.3.1（L1）：對照表裡沒有這一項", …]
 */
export function checkAsvsMap(pinned, map, today) {
  const errors = [];
  if (requirementsDigest(pinned.requirements) !== pinned.requirementsSha256)
    errors.push("asvs-requirements.json 的編號清單和它記下的 requirementsSha256 不合：這份檔只能由 scripts/asvsSource.mjs 從 OWASP 的發布檔產生，不要手改");
  if (map.version !== pinned.version) errors.push(`對照表是 ASVS ${map.version}，釘住的標準是 ${pinned.version}`);
  const wanted = new Map(pinned.requirements.filter(([, level]) => MAP_LEVELS.has(level)));
  for (const id of wanted.keys()) {
    const chapter = id.split(".")[0];
    if (!pinned.text?.chapters?.[chapter]) errors.push(`${id}：釘住的標準沒有 ${chapter} 這一章的原文連結`);
  }
  const entries = Array.isArray(map.requirements) ? map.requirements : [];
  const seen = new Map();
  for (const e of entries) seen.set(e?.id, (seen.get(e?.id) ?? 0) + 1);
  for (const [id, level] of wanted) {
    const n = seen.get(id) ?? 0;
    if (n === 0) errors.push(`${id}（L${level}）：對照表裡沒有這一項（每個 L1/L2 項目要剛好一筆）`);
    else if (n > 1) errors.push(`${id}：對照表裡出現 ${n} 次（每個 L1/L2 項目要剛好一筆）`);
  }
  for (const e of entries) {
    const id = e?.id;
    if (!wanted.has(id)) { errors.push(`${String(id)}：不是 ASVS ${pinned.version} 的 L1/L2 項目（L3 或不存在的編號）`); continue; }
    if (e.level !== wanted.get(id)) errors.push(`${id}：level 寫 ${String(e.level)}，標準裡是 ${wanted.get(id)}`);
    if (!STATUSES.has(e.status)) { errors.push(`${id}：狀態「${String(e.status)}」不認得（guarded／not-applicable／gap／manual）`); continue; }
    if (e.status === "guarded" && !(Array.isArray(e.tests) && e.tests.length > 0 && e.tests.every((t) => typeof t === "string" && /^[^:]+::.+$/.test(t))))
      errors.push(`${id}：guarded 要列出測試，每個寫成「測試檔::測試名稱」`);
    if (e.status === "not-applicable" && !text(e.reason)) errors.push(`${id}：not-applicable 要寫 reason（為什麼不適用）`);
    if (e.status === "gap" && !(Number.isInteger(e.issue) && e.issue > 0 && text(e.note))) errors.push(`${id}：gap 要有 issue（編號）與 note（缺什麼）`);
    if (e.status === "manual") {
      if (!text(e.how)) errors.push(`${id}：manual 要寫 how（人怎麼檢查）`);
      if (!DAY.test(String(e.lastChecked)) || Number.isNaN(Date.parse(`${e.lastChecked}T00:00:00Z`))) errors.push(`${id}：manual 要有 lastChecked（YYYY-MM-DD）`);
      else {
        const age = daysBetween(e.lastChecked, today);
        if (age < 0) errors.push(`${id}：lastChecked ${e.lastChecked} 在今天（${today}）之後`);
        else if (age > MANUAL_MAX_DAYS) errors.push(`${id}：人工檢查上次是 ${e.lastChecked}（${age} 天前），超過 ${MANUAL_MAX_DAYS} 天：重查後更新 lastChecked`);
      }
    }
  }
  return errors;
}

/**
 * The tests the guarded entries name, split into file and title.
 *   testRefs({ requirements: [{ id: "V3.4.1", status: "guarded", tests: ["packages/a/x.test.ts::sends HSTS"] }] })
 *     → [{ id: "V3.4.1", file: "packages/a/x.test.ts", title: "sends HSTS" }]
 */
export function testRefs(map) {
  return (map.requirements ?? []).filter((e) => e.status === "guarded" && Array.isArray(e.tests)).flatMap((e) =>
    e.tests.map((t) => {
      const at = t.indexOf("::");
      return { id: e.id, file: t.slice(0, at), title: t.slice(at + 2) };
    }));
}

/**
 * What is wrong with the named tests, one line per problem (empty = fine): the file is missing, no CI job runs it, it
 * declares no test with that exact title, or that test never runs or is written to fail (`it.fails`). The caller supplies
 * the file system and CI view: `exists(file)`, `titles(file)` → [{ title, skipped, fails }] (sources.ts testTitles) and
 * `unreached`, the files no CI job runs
 * (ciReachLib.mjs unreachedTests).
 *   checkTestRefs(testRefs(map), { exists, titles, unreached: new Set() }) → [] or ["V3.4.1：… 裡沒有叫「sends HSTS」的測試"]
 */
export function checkTestRefs(refs, { exists, titles, unreached }) {
  const errors = [];
  for (const { id, file, title } of refs) {
    if (!exists(file)) { errors.push(`${id}：測試檔 ${file} 不存在`); continue; }
    if (unreached.has(file)) errors.push(`${id}：${file} 沒有任何 CI 工作在跑（scripts/ciReachLib.mjs），不算守住`);
    const found = titles(file).filter((t) => t.title === title);
    if (found.length === 0) errors.push(`${id}：${file} 裡沒有叫「${title}」的測試（寫 it()/test() 的完整標題）`);
    else if (!found.some((t) => !t.skipped && !t.fails)) {
      if (found.some((t) => !t.skipped)) errors.push(`${id}：${file} 的「${title}」寫成 .fails（斷言失敗才算通過，記的是還沒修的洞），不算守住`);
      else errors.push(`${id}：${file} 的「${title}」被跳過（.skip／.todo／寫死的 skipIf、runIf），不算守住`);
    }
  }
  return errors;
}
