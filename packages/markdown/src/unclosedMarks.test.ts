// A long run of a mark that never closes must cost in step with its length: these parses run on the server, on a note's
// whole text, when it is downloaded, copied or published (#3233: backticks; #3246: `[[`). Each body is compared with one
// a quarter of its size (linearTiming.testing.ts), so a slow machine does not fail it. A new syntax adds its marks here.

import { describe, expect, it } from "vitest";
import { bestRatio, FAST_MS, MAX_RATIO } from "./linearTiming.testing.js";
import { parserFor } from "./parsers.js";

const MARKS = ["[", "[[", "[[a", "[[a|", "[[a]", "(", "]", "](", "]a", "`", "*", "_", "{", "$", "$$", "!", "![[", "<", "|", "~"];

const LENGTH = 16_000;
const body = (mark: string, length: number) => mark.repeat(Math.ceil(length / mark.length));

// A `]` after an opener that was already refused, which is as slow to walk past as none at all (#3255).
const PREFIXES = ["[", "![", "[a](b) "];

function linear(prefix: string, mark: string) {
  const parse = (text: string) => () => void parserFor("drawnLinks").parse(text);
  const small = parse(prefix + body(mark, LENGTH / 4)), big = parse(prefix + body(mark, LENGTH));
  small(); // warm-up
  const { ratio, fastestBigMs } = bestRatio(small, big);
  if (fastestBigMs > FAST_MS) expect(ratio, `${JSON.stringify(prefix + mark)}: growth for 4× the length`).toBeLessThan(MAX_RATIO);
}

describe("a long run of an unclosed mark parses in linear time", () => {
  for (const mark of MARKS) it(JSON.stringify(mark), () => linear("", mark), 120_000);
  for (const prefix of PREFIXES) {
    for (const mark of ["]", "]("]) it(`${JSON.stringify(prefix)} then ${JSON.stringify(mark)}`, () => linear(prefix, mark), 120_000);
  }
});
