// A long run of a mark that never closes must cost in step with its length: these parses run on the server, on a note's
// whole text, when it is downloaded, copied or published (#3233: backticks; #3246: `[[`). Each body is compared with one
// a quarter of its size (linearTiming.testing.ts), so a slow machine does not fail it. A new syntax adds its marks here.

import { describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../scripts/lib/expectedFailure.mjs";
import { bestRatio, FAST_MS, MAX_RATIO } from "./linearTiming.testing.js";
import { parserFor } from "./parsers.js";

const MARKS = ["[", "[[", "[[a", "[[a|", "[[a]", "(", "]", "](", "`", "*", "_", "{", "$", "$$", "!", "![[", "<", "|", "~"];

// Still quadratic, each with why. The mark stays on the list; when it is fixed its test turns red and leaves this table.
const KNOWN: Record<string, string> = {
  // micromark and its GFM extensions walk back over every earlier token at each `]`, looking for the `[` that opens it.
  "]": "label end",
  "](": "label end",
};

const LENGTH = 16_000;
/** A known quadratic mark shows its growth at half the length, in a quarter of the time. */
const KNOWN_LENGTH = LENGTH / 2;
const body = (mark: string, length: number) => mark.repeat(Math.ceil(length / mark.length));

function linear(mark: string) {
  const parse = (text: string) => () => void parserFor("drawnLinks").parse(text);
  const length = KNOWN[mark] ? KNOWN_LENGTH : LENGTH;
  const small = parse(body(mark, length / 4)), big = parse(body(mark, length));
  small(); // warm-up
  const { ratio, fastestBigMs } = bestRatio(small, big);
  if (fastestBigMs > FAST_MS) expect(ratio, `${JSON.stringify(mark)}: growth for 4× the length`).toBeLessThan(MAX_RATIO);
}

describe("a long run of an unclosed mark parses in linear time", () => {
  for (const mark of MARKS) {
    const test = KNOWN[mark] ? itFailsBecause(/growth for 4× the length/) : it;
    test(`${JSON.stringify(mark)}${KNOWN[mark] ? ` (FINDING, quadratic: ${KNOWN[mark]})` : ""}`, () => linear(mark), 120_000);
  }
});
