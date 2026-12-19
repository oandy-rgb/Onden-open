// The logic of the changed-lines mutation gate (CLI: scripts/mutationGate.mjs; why and how: docs/agents/testing.md,
// 「變異測試：改到的行」). Pure functions here, so the self-test can feed them text.
//
// The unit is "a surviving mutant on a line this branch changed in a hot file", not a score: a score moves with
// every refactor, a mutant on a line you just wrote is yours to kill (with a test) or to explain (equivalent mutant).

/** `*` = within one folder, `**` = across folders. Nothing else is special. */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      out += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") out += "[^/]*";
    else out += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

/** Added or changed line numbers (1-based, in the new file) from `git diff -U0` of ONE file. Pure deletions add none. */
export function changedLineNumbers(diffText) {
  const lines = new Set();
  for (const m of diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.add(start + i);
  }
  return lines;
}

/** `git diff -U0` of many files → Map(file → Set of changed line numbers). */
export function changedLinesByFile(diffText) {
  const out = new Map();
  for (const part of diffText.split(/^diff --git /m).slice(1)) {
    const file = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1];
    if (!file) continue; // deleted file: `+++ /dev/null`
    out.set(file, changedLineNumbers(part));
  }
  return out;
}

/** [3,4,5,9] → "3-5,9-9": what Stryker's `--mutate file:from-to` takes. */
export function toRanges(lineSet) {
  const sorted = [...lineSet].sort((a, b) => a - b);
  const ranges = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges.map(([a, b]) => `${a}-${b}`);
}

const isCode = (file) => /\.(ts|tsx|mjs|js)$/.test(file) && !/\.(test|spec)\.[a-z]+$/.test(file);

/**
 * Checks the hot list against the tree and against the changed files; returns the problems (empty = fine).
 *   hot      { scopes: string[], entries: [{ pattern, reason }], excluded: [{ pattern, reason }] }
 *   allFiles every tracked file (to see that each pattern still matches something)
 *   changed  the files this branch added or changed
 */
export function checkHotList(hot, allFiles, changed) {
  const problems = [];
  const hotRes = hot.entries.map((e) => globToRegExp(e.pattern));
  const exclRes = hot.excluded.map((e) => globToRegExp(e.pattern));
  const matchesNothing = (re) => !allFiles.some((f) => re.test(f));
  hot.entries.forEach((e, i) => {
    if (!e.reason?.trim()) problems.push(`hot-files 條目沒有理由：${e.pattern}`);
    if (matchesNothing(hotRes[i])) problems.push(`hot-files 條目找不到任何檔案（改名或刪除了？請同一個 PR 更新清單）：${e.pattern}`);
  });
  hot.excluded.forEach((e, i) => {
    if (!e.reason?.trim()) problems.push(`excluded 條目沒有理由：${e.pattern}`);
    if (matchesNothing(exclRes[i])) problems.push(`excluded 條目找不到任何檔案：${e.pattern}`);
  });
  const scopeRes = hot.scopes.map(globToRegExp);
  for (const f of changed) {
    if (!isCode(f) || !scopeRes.some((re) => re.test(f))) continue;
    if (hotRes.some((re) => re.test(f)) || exclRes.some((re) => re.test(f))) continue;
    problems.push(`${f} 在受保護範圍內，但既不在 entries 也不在 excluded：加進清單（並讓測試殺得到它），或寫理由放進 excluded`);
  }
  return problems;
}

const collapse = (s) => s.replace(/\s+/g, " ").trim();

/** The text a mutant replaces, one line, cut at 120 characters. */
export function originalText(source, location) {
  const lines = source.split("\n");
  const { start, end } = location;
  const text = start.line === end.line
    ? lines[start.line - 1].slice(start.column - 1, end.column - 1)
    : [lines[start.line - 1].slice(start.column - 1), ...lines.slice(start.line, end.line - 1), lines[end.line - 1].slice(0, end.column - 1)].join("\n");
  const one = collapse(text);
  return one.length > 120 ? `${one.slice(0, 120)}…` : one;
}

/**
 * What names a mutant in the exception list: file, mutator, the code and what it became. No line number (a refactor above
 * would move it), so one entry covers the same mutation wherever in that file it sits.
 */
export function mutantKey(file, mutantRecord, source) {
  const replacement = collapse(String(mutantRecord.replacement ?? ""));
  return `${file} | ${mutantRecord.mutatorName} | ${originalText(source, mutantRecord.location)} => ${replacement.length > 120 ? `${replacement.slice(0, 120)}…` : replacement}`;
}

const KILLED = new Set(["Killed", "Timeout", "RuntimeError"]);

/**
 * A Stryker mutation.json (schema 2) → counts, and the mutants on `changed` lines that no test killed and no exception explains.
 *   report   parsed mutation.json
 *   pathOf   Stryker's file key → repo-relative path
 *   changed  Map(repo-relative file → Set of changed lines)
 *   excepted Set of mutantKey strings
 */
export function evaluate(report, pathOf, changed, excepted) {
  const counts = { generated: 0, killed: 0, survived: 0, noCoverage: 0, other: 0, excepted: 0 };
  const failing = [];
  for (const [key, entry] of Object.entries(report.files ?? {})) {
    const file = pathOf(key);
    const lines = changed.get(file);
    for (const m of entry.mutants ?? []) {
      if (lines && !lines.has(m.location.start.line)) continue; // Stryker's range is by overlap; the gate is by start line
      counts.generated++;
      if (KILLED.has(m.status)) counts.killed++;
      else if (m.status === "Survived" || m.status === "NoCoverage") {
        const k = mutantKey(file, m, entry.source);
        if (excepted.has(k)) counts.excepted++;
        else {
          counts[m.status === "Survived" ? "survived" : "noCoverage"]++;
          failing.push({ file, line: m.location.start.line, status: m.status, mutator: m.mutatorName, key: k, original: originalText(entry.source, m.location), replacement: collapse(String(m.replacement ?? "")) });
        }
      } else counts.other++;
    }
  }
  failing.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { counts, failing };
}
