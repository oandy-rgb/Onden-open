// @vitest-environment node
// Guard: React's react-hooks/set-state-in-effect (owner 2026-12-14) — no setState called synchronously in a
// useEffect/useLayoutEffect body (it renders twice and chains effects). The files that did it on 2026-12-14 are
// counted per file in scripts/allowlist-baseline.json (rule fe-set-state-in-effect) and may only shrink: a file
// not listed may have none, a listed file may not exceed its count. The number of effects in a component is not
// limited. Lint (eslint.config.js) refuses unlisted files as you type; this test counts every file, listed ones
// included, with eslint-disable comments ignored. Lower the baseline: npm run allowlist:baseline.
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { checkRule, compareToBaseline, countByFile, readBaseline } from "../../../../../scripts/allowlistLib.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const RULE = "fe-set-state-in-effect";
const RULE_ID = "react-hooks/set-state-in-effect";
const META = { what: "setState called synchronously in an effect body (react-hooks/set-state-in-effect)" };

// The project's own config (parser, file scope), with the rule back on for the files it skips and every other rule off.
const eslint = () => new ESLint({
  cwd: ROOT,
  allowInlineConfig: false,
  overrideConfig: { files: ["src/**/*.{ts,tsx}"], rules: { [RULE_ID]: "error" } },
  ruleFilter: ({ ruleId }) => ruleId === RULE_ID,
});

/** src-relative path per hit (`components/X.tsx`), the key format of the baseline. */
function hits(results: ESLint.LintResult[]) {
  const fatal = results.flatMap((r) => r.messages.filter((m) => m.fatal).map((m) => `${r.filePath}: ${m.message}`));
  expect(fatal, "a file that does not parse is not counted").toEqual([]);
  return results.flatMap((r) => r.messages.filter((m) => m.ruleId === RULE_ID).map(() => r.filePath.slice(`${ROOT}src/`.length)));
}

describe("setState in an effect body (fe-set-state-in-effect)", () => {
  it("no file has more than its baseline count", async () => {
    const result = checkRule(RULE, countByFile(hits(await eslint().lintFiles(["src"]))), META);
    for (const note of result.notes) console.info(note);
    expect(result.errors.join("\n")).toBe("");
  }, 300_000);
});

// Self-test: probe components, linted as if they sat at a path in src, then compared with a baseline.
const component = (effects: string[]) => [
  `import { useEffect, useLayoutEffect, useState } from "react";`,
  `declare function load(id: string): Promise<string>;`,
  `declare function subscribe(cb: (x: string) => void): () => void;`,
  `export function Probe({ id }: { id: string }) {`,
  `  const [v, setV] = useState("");`,
  ...effects.map((e) => `  ${e}`),
  `  return <p>{v}</p>;`,
  `}`,
].join("\n");
const SYNC = `useEffect(() => { setV(id); }, [id]);`;
const SYNC_LAYOUT = `useLayoutEffect(() => { setV(id); }, [id]);`;

const counted = async (file: string, effects: string[]) =>
  countByFile(hits(await eslint().lintText(component(effects), { filePath: `${ROOT}src/${file}` })));
const verdict = async (file: string, effects: string[], baseline: Record<string, Record<string, number>>) =>
  compareToBaseline(RULE, await counted(file, effects), META, baseline);

describe("the guard refuses what it should", () => {
  const listed = { [RULE]: { "components/__Listed.tsx": 2 } };

  it("a file not in the baseline may not set state in an effect body", async () => {
    const result = await verdict("components/__New.tsx", [SYNC], listed);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("components/__New.tsx：這個檔不准用 setState called synchronously in an effect body");
  });
  it("the real baseline does not list a new file either", async () => {
    expect((await verdict("components/__New.tsx", [SYNC], readBaseline())).ok).toBe(false);
  });
  it("a listed file within its count passes; one over its count is refused", async () => {
    expect((await verdict("components/__Listed.tsx", [SYNC, SYNC_LAYOUT], listed)).ok).toBe(true);
    const over = await verdict("components/__Listed.tsx", [SYNC, SYNC_LAYOUT, SYNC], listed);
    expect(over.ok).toBe(false);
    expect(over.errors.join("\n")).toContain("（3 處，基準 2）");
  });
  it("a listed file below its count passes and says the baseline can come down", async () => {
    const result = await verdict("components/__Listed.tsx", [SYNC], listed);
    expect(result.ok).toBe(true);
    expect(result.notes.join("\n")).toContain("從 2 降到 1");
  });
  it("useLayoutEffect counts as an effect", async () => {
    expect(await counted("components/__New.tsx", [SYNC_LAYOUT])).toEqual({ "components/__New.tsx": 1 });
  });
  it("an eslint-disable comment does not hide a hit", async () => {
    expect(await counted("components/__New.tsx", [`// eslint-disable-next-line ${RULE_ID}`, SYNC])).toEqual({ "components/__New.tsx": 1 });
  });
});

describe("the guard leaves alone what it should", () => {
  const LEGIT: [string, string][] = [
    ["an event listener the effect registers", `useEffect(() => { const on = () => setV("x"); window.addEventListener("resize", on); return () => window.removeEventListener("resize", on); }, []);`],
    ["a promise callback", `useEffect(() => { let live = true; void load(id).then((x) => { if (live) setV(x); }); return () => { live = false; }; }, [id]);`],
    ["an async function after an await", `useEffect(() => { void (async () => { const x = await load(id); setV(x); })(); }, [id]);`],
    ["a subscription callback", `useEffect(() => subscribe((x) => setV(x)), []);`],
    ["a timer callback", `useEffect(() => { const t = setTimeout(() => setV(id), 10); return () => clearTimeout(t); }, [id]);`],
  ];
  it.each(LEGIT)("setState inside %s is not a hit", async (_name, effect) => {
    const result = await verdict("components/__New.tsx", [effect], { [RULE]: {} });
    expect(result.errors).toEqual([]);
    expect(await counted("components/__New.tsx", [effect])).toEqual({});
  });
  it("as many effects as a component needs are fine (no cap on effects)", async () => {
    const many = Array.from({ length: 12 }, () => LEGIT[0]![1]);
    expect(await counted("components/__New.tsx", many)).toEqual({});
  });
});

describe("npm run lint enforces it too", () => {
  const lint = new ESLint({ cwd: ROOT });
  const lintHits = async (file: string, effects: string[]) =>
    (await lint.lintText(component(effects), { filePath: `${ROOT}src/${file}` }))[0]!.messages.filter((m) => m.ruleId === RULE_ID).length;

  it("lint refuses a file not in the baseline", async () => {
    expect(await lintHits("components/__New.tsx", [SYNC])).toBe(1);
  });
  it("lint skips a listed file (this guard holds it to its count)", async () => {
    const listed = Object.keys(readBaseline()[RULE] ?? {});
    if (listed.length === 0) return; // the baseline is empty: every file is linted
    expect(await lintHits(listed[0]!, [SYNC])).toBe(0);
  });
});
