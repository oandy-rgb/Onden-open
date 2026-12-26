import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { changedSpan } from "../lib/changedSpan";

const halfCharacter = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// (😀 😂 share their first half, 😀 🈀 their second)
const PIECES = ["a", "\n", "😀", "😂", "🈀"];

describe("changedSpan", () => {
  it("never cuts a character in two, and turns the one text into the other", () => {
    const texts = [""];
    for (let n = 0; n < 3; n++) texts.push(...texts.flatMap((t) => PIECES.map((p) => t + p)));
    for (const from of texts) for (const to of texts) {
      const span = changedSpan(from, to);
      expect([span.insert, from.slice(span.from, span.to), from.slice(0, span.from), from.slice(span.to)].filter((s) => halfCharacter.test(s)), JSON.stringify([from, to])).toEqual([]);
      expect(from.slice(0, span.from) + span.insert + from.slice(span.to)).toBe(to);
    }
  });

  // Two editors each swap one face for another: moved over each other, their changes must not leave half of one.
  it("two such changes made side by side leave whole characters", () => {
    const [a, b] = ["😂", "😁"].map((to) => ChangeSet.of(changedSpan("😀", to), 2));
    const merged = b!.map(a!).apply(a!.apply(Text.of(["😀"]))).toString();
    expect(halfCharacter.test(merged), JSON.stringify(merged)).toBe(false);
  });
});
