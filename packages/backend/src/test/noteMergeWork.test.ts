// How much work the paragraph merge's last check does on a long note (services/noteMerge/lineCheck.ts), counted and not timed: the server answers
// nothing else while it works out what a person may choose between.
import { afterEach, describe, expect, it, vi } from "vitest";

const compared = vi.hoisted(() => ({ times: 0 }));
vi.mock("../services/noteMerge/same.js", async (original) => {
  const same = await original<typeof import("../services/noteMerge/same.js")>();
  return { ...same, sameParagraph: (...pair: Parameters<typeof same.sameParagraph>) => { compared.times++; return same.sameParagraph(...pair); } };
});
const { wordsOfBoth } = await import("../services/paragraphUnion.js");

afterEach(() => { compared.times = 0; });

describe("choosing between versions of a long note", () => {
  it("does not compare the paragraphs nobody changed with the ones another version took out", () => {
    const count = 500;
    const lines = Array.from({ length: count }, (_, i) => `${String.fromCodePoint(0x4e00 + i * 7, 0x5e00 + i * 5, 0x6e00 + i * 3)}第${i}段`);
    const base = lines.join("\n\n");
    const one = lines.map((l, i) => (i === count / 2 ? `${l}，改了一點` : l)).join("\n\n");
    // two paragraphs in five gone, and eight of the rest with a sentence more
    const other = lines.flatMap((l, i) => (i % 5 < 2 ? [] : [i % 60 === 3 ? `${l}，又補一句` : l])).join("\n\n");
    const both = wordsOfBoth(other, [{ text: one, body: one, base }]);
    expect(both).toContain("改了一點");
    expect(both).toContain("又補一句");
    // 200 paragraphs gone × 300 left as they were = 60,000 comparisons for nothing
    expect(compared.times).toBeGreaterThan(0);
    expect(compared.times).toBeLessThan(count * 20);
  });
});

describe("keeping both where the two versions each joined the paragraphs in pairs", () => {
  it("does not compare every paragraph with every one the other version wrote", () => {
    const count = 500;
    const lines = Array.from({ length: count }, (_, i) => `${String.fromCodePoint(0x4e00 + i * 7, 0x5e00 + i * 5, 0x6e00 + i * 3)}第${i}段`);
    const text = (all: readonly string[]) => `${all.join("\n\n")}\n`;
    const pairs = (from: number) => text(Array.from({ length: count / 2 - from }, (_, i) => `${lines[2 * i + from]}${lines[2 * i + 1 + from]}`));
    expect(wordsOfBoth(pairs(0), [{ text: pairs(1), body: pairs(1), base: text(lines) }])).toContain(`${lines[1]}${lines[2]}`);
    expect(compared.times).toBeLessThan(count * 20);
  });
});

describe("keeping both where one version joined a note of one repeated line in pairs", () => {
  // every joined paragraph reads the same, so each is made of every pair the original had: the joins come back once per copy of what they went into
  it("works it out without running out of stack, and in reasonable time", () => {
    for (const count of [1_000, 2_000]) {
      const text = (all: readonly string[]) => `${all.join("\n\n")}\n`;
      const base = text(Array.from({ length: count }, () => "同一行。")), paired = text(Array.from({ length: count / 2 }, () => "同一行。同一行。"));
      const started = performance.now();
      for (const [shown, version] of [[paired, base], [base, paired]]) {
        expect(wordsOfBoth(shown, [{ text: version, body: version, base }])).toContain("同一行。同一行。");
      }
      expect(performance.now() - started).toBeLessThan(20_000);
    }
  });
});
