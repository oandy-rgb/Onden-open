// Guard: the known-class list (scripts/known-class-seeds-baseline.json; owner 2026-11-30). A random property that a known,
// still-open defect keeps red on fresh seeds runs on a listed seed in PR runs and on fresh seeds in the daily run
// (PROPS_ALL_FRESH=1, scripts/lib/testSeed.mjs). The list only shrinks (npm run ratchet:check); this guard keeps it honest:
//   - every entry is asked for: its file calls knownClassSeed("<name>") (or passes it as knownClass), so no entry is dead;
//   - every name a test asks for is on the list: removing an entry whose class is still open turns this red (and the test
//     itself throws), instead of the property quietly going back to fresh seeds and red for everyone;
//   - every pin an entry names is still an `it.fails` in its file. The pin is how "the issue is closed" reaches a test without
//     gh: the fix makes the pinned case pass, vitest turns the `it.fails` red, the fix PR changes it to `it`, and then this
//     guard asks that the entry go in the same PR. (An issue closed without a fix leaves the pin failing: the entry stays,
//     which is right, since the class still makes the property red.)
// Rules in docs/agents/testing.md, section 種子.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACKAGES, TEST_FILES } from "./testSources";

type Entry = { file: string; issues: number[]; pins: string[]; seed: string };
type List = Record<string, Entry>;

const LIST_PATH = join(PACKAGES, "..", "scripts", "known-class-seeds-baseline.json");
const readList = (): List => (JSON.parse(readFileSync(LIST_PATH, "utf8")) as { classes: List }).classes;
const source = (file: string): string => readFileSync(join(PACKAGES, "..", file), "utf8");

/** Names asked for in `text`: knownClassSeed("…") and `knownClass: "…"`, plus a stampedMergeSim-style map's values. */
export function askedNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/knownClassSeed\(\s*"([^"]+)"\s*\)|knownClass:\s*"([^"]+)"/g)) out.push((m[1] ?? m[2])!);
  // A map from scenario to list name (stampedMergeSim's KNOWN_CLASS): values that look like list names, "<test>: <what>".
  const map = /const KNOWN_CLASS[^=]*=\s*\{([\s\S]*?)\};/.exec(text);
  if (map) for (const m of map[1]!.matchAll(/:\s*"([^"]+)"/g)) out.push(m[1]!);
  return out;
}

/** Problems of `list` against the test sources (`read(file)`, `files` the test files relative to the repo). */
export function listProblems(list: List, files: string[], read: (file: string) => string): string[] {
  const problems: string[] = [];
  const asked = new Map<string, string[]>();
  for (const file of files) for (const name of askedNames(read(file))) asked.set(name, [...(asked.get(name) ?? []), file]);
  for (const [name, where] of asked) {
    if (!list[name]) problems.push(`${where.join(", ")} asks for the known class "${name}", which is not on scripts/known-class-seeds-baseline.json. Its class is still open while the test asks for it: put the entry back, or, if the class is fixed, drop the call too.`);
  }
  for (const [name, entry] of Object.entries(list)) {
    if (!/^\d+$/.test(entry.seed)) problems.push(`"${name}": seed ${JSON.stringify(entry.seed)} is not a whole number written as a string`);
    if (!entry.issues?.length) problems.push(`"${name}": names no issue`);
    if (!entry.pins?.length) problems.push(`"${name}": names no it.fails pin`);
    if (!asked.get(name)?.includes(entry.file)) problems.push(`"${name}": ${entry.file} does not ask for it (knownClassSeed("${name}")): a dead entry, remove it`);
    let text = "";
    try { text = read(entry.file); } catch { problems.push(`"${name}": ${entry.file} does not exist`); continue; }
    for (const issue of entry.issues ?? []) if (!text.includes(`#${issue}`)) problems.push(`"${name}": ${entry.file} never mentions issue #${issue} (its FINDING comment names it)`);
    for (const pin of entry.pins ?? []) {
      const pinned = text.split("\n").some((line) => /\bit\.fails\b/.test(line) && line.includes(pin));
      if (!pinned) problems.push(`"${name}": "${pin}" is no longer an it.fails in ${entry.file}. Its class is fixed: remove this entry and its knownClassSeed call, so the property takes fresh seeds again.`);
    }
  }
  return problems;
}

const repoFile = (f: string) => `packages/${f}`;
/** The test files that may ask for a known class: all of them but this guard, whose messages spell the call out. */
const ASKING = TEST_FILES.filter((f) => !f.endsWith("guards/knownClassSeeds.guard.test.ts")).map(repoFile);

describe("the known-class list", () => {
  it("every entry is asked for, every name asked for is listed, and every pin is still an it.fails", () => {
    expect(listProblems(readList(), ASKING, source)).toEqual([]);
  });

  // Negative controls on the real list and sources: the guard must see each of the three ways the list goes wrong.
  it("control: removing an entry whose class is still open is red", () => {
    const list = readList();
    const [name] = Object.keys(list);
    delete list[name!];
    expect(listProblems(list, ASKING, source).join("\n")).toContain(`asks for the known class "${name}"`);
  });

  it("control: a pin turned into a plain `it` (its class fixed) is red until the entry goes", () => {
    const list = readList();
    const [name, entry] = Object.entries(list)[0]!;
    const fixed = (file: string) => file === entry.file ? source(file).replace(/it\.fails(?=[^\n]*FINDING)/g, "it") : source(file);
    expect(listProblems(list, ASKING, fixed).join("\n")).toContain(`"${name}": "${entry.pins[0]}" is no longer an it.fails`);
  });

  it("control: an entry no test asks for is red", () => {
    const list = { ...readList(), "nowhere: nothing": { file: "packages/site/src/palette.test.ts", issues: [2149], pins: ["FINDING button-label-contrast"], seed: "1" } };
    expect(listProblems(list, ASKING, source).join("\n")).toContain(`"nowhere: nothing": packages/site/src/palette.test.ts does not ask for it`);
  });
});
