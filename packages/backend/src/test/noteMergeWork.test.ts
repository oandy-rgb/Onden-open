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
