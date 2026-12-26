// The export finds code spans without the regex that took seconds on a long run of
// backticks (services/exportCodeSpans.ts): the same spans as that regex, in linear time.
import { describe, expect, it } from "vitest";
import { codeSpans } from "../services/exportCodeSpans.js";
import { taskLine } from "../services/taskListFile.js";
import { rewriteLinks, wikilinkIndex, wikilinksByFileName } from "../services/exportZip.js";
import { seedFrom } from "./helpers/propsConfig.js";
import { bestRatio, timed, CEILING_MS, FAST_MS, MAX_RATIO } from "../../../markdown/src/linearTiming.testing.js";

/** A small stream from the run's seed (PROPS_SEED replays it). */
function picker(): (n: number) => number {
  let state = (seedFrom("EXPORT_SPANS_SEED") % 2147483646) + 1;
  return (n) => (state = (state * 48271) % 2147483647) % n;
}

/** The expression the scanner replaced: the reference answer. */
const OLD = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)/gm;
const oldSpans = (text: string) => [...text.matchAll(OLD)].map((m) => [m.index, m.index + m[0].length]);

describe("codeSpans gives the old expression's spans", () => {
  const PIECES = ["`", "`", "``", "```", "````", "~", "~~~", "\n", "\n", "\r", "\u2028", " ", "a", "字", "\\", "[t](onden://node/x)", "[[A]]"];
  it("on 6,000 small random texts", () => {
    const pick = picker();
    let spans = 0;
    for (let round = 0; round < 6000; round++) {
      const text = Array.from({ length: pick(30) }, () => PIECES[pick(PIECES.length)]).join("");
      const expected = oldSpans(text);
      spans += expected.length;
      expect(codeSpans(text), JSON.stringify(text)).toEqual(expected);
    }
    expect(spans).toBeGreaterThan(3000); // the texts do hold code
  });
});

describe("finding code in an export stays linear", () => {
  const shapes: Record<string, (n: number) => string> = {
    "one long backtick run": (n) => "`".repeat(n),
    "a run, then text": (n) => "`".repeat(n / 2) + "a".repeat(n / 2),
    "runs of many lengths": (n) => Array.from({ length: Math.floor(Math.sqrt(2 * n)) }, (_, i) => "`".repeat(i + 1)).join(" "),
    "fence lines ended by CR": (n) => "```\r".repeat(n / 4),
    "unclosed fence": (n) => "```\n" + "~~~\n".repeat(n / 4),
    "long tilde run": (n) => "~".repeat(n),
  };
  const passes: Record<string, (text: string) => unknown> = {
    rewriteLinks: (text) => rewriteLinks(text, new Map(), "./"),
    wikilinksByFileName: (text) => wikilinksByFileName(text, wikilinkIndex([]), new Map(), new Map()),
  };
  for (const [name, run] of Object.entries(passes)) {
    it(name, () => {
      for (const [shape, textOf] of Object.entries(shapes)) {
        const big = textOf(80_000), small = textOf(20_000);
        if (timed(() => run(big)) < FAST_MS) continue;
        const { ratio, smallMs, bigMs, fastestBigMs } = bestRatio(() => run(small), () => run(big));
        if (fastestBigMs < FAST_MS) continue;
        const label = `${name} on ${shape}: ${smallMs.toFixed(1)} → ${bigMs.toFixed(1)} ms for 4× the length`;
        expect(fastestBigMs, label).toBeLessThan(CEILING_MS);
        expect(ratio, label).toBeLessThan(MAX_RATIO);
      }
    }, 120_000);
  }
});

describe("a long run of spaces in an exported task line", () => {
  const task = (value: string) => ({ id: "11111111-1111-1111-1111-111111111111", title: value, fields: {}, bodyLink: null, doneOn: null });
  it("is written in linear time, as before", () => {
    const run = (n: number) => () => taskLine(task(`a${" ".repeat(n)}b`));
    const { ratio, fastestBigMs } = bestRatio(run(20_000), run(80_000));
    if (fastestBigMs >= FAST_MS) expect(ratio, `${fastestBigMs.toFixed(0)} ms`).toBeLessThan(MAX_RATIO);
  }, 120_000);
  it("joins only the runs that hold a line break", () => {
    const pick = picker();
    const PIECES = [" ", "\t", "\n", "\r", "\u3000", "a", "字"];
    for (let round = 0; round < 2000; round++) {
      const title = Array.from({ length: pick(16) }, () => PIECES[pick(PIECES.length)]).join("");
      const before = title.replace(/\s*[\r\n]+\s*/g, " ").trim();
      expect(taskLine(task(title)).startsWith(`- [ ] ${before} ^`), JSON.stringify(title)).toBe(true);
    }
  });
});
