// A save that meets newer text is merged while the workspace's event lock is held (services/nodeUpdate.ts), so the merge by paragraphs has a budget on a
// note of 20,000 paragraphs. Counted, not timed: how often the text is cut apart, how much of it, and how many paragraphs are compared by their words.
// Each grows with the note's length; comparing every paragraph with every other would be hundreds of millions.
import { describe, expect, it, vi } from "vitest";

const work = vi.hoisted(() => ({ compared: 0, cuts: 0, cutChars: 0 }));
vi.mock("@onden/markdown", async (original) => {
  const real = await original<typeof import("@onden/markdown")>();
  return { ...real, bigrams: (text: string) => { work.compared++; return real.bigrams(text); } };
});
vi.mock("../services/eventLog/index.js", async (original) => {
  const real = await original<typeof import("../services/eventLog/index.js")>();
  return {
    ...real,
    unitDice: (...args: Parameters<typeof real.unitDice>) => { work.compared++; return real.unitDice(...args); },
    splitUnits: (text: string) => { work.cuts++; work.cutChars += text.length; return real.splitUnits(text); },
  };
});

import { mergeSavedText } from "../services/noteMerge/index.js";

const PARAGRAPHS = 20_000;
const base = Array.from({ length: PARAGRAPHS }, (_, i) => `Paragraph ${i} about item ${i % 97} and ${(i * 7919) % 10007}.`);
const text = (paragraphs: readonly string[]) => `${paragraphs.join("\n\n")}\n`;
const edited = (at: number, word: string) => base.map((p, i) => (i === at ? `${p} ${word}` : p));

describe("a save merged by paragraphs under the event lock", () => {
  it.each([
    ["one paragraph edited on each side", edited(10, "sent"), edited(15_000, "held")],
    ["a paragraph moved, another edited", [...base.slice(1), base[0]!], edited(100, "held")],
    ["a hundred moved together, another edited", [...base.slice(100), ...base.slice(0, 100)], edited(500, "held")],
    ["a sentence cut in two, a neighbour edited", [base[0]!.slice(0, 20), base[0]!.slice(20), ...base.slice(1)], edited(2, "held")],
    ["the whole note in reverse, one edited", [...base].reverse(), edited(500, "held")],
  ])("%s: merged, within the budget", (_name, sent, held) => {
    const length = text(base).length;
    Object.assign(work, { compared: 0, cuts: 0, cutChars: 0 });
    const merged = mergeSavedText(text(base), text(sent), text(held), { by: "person" });
    expect(merged.clean).toBe(true);
    expect(merged.merged).toContain("held");
    expect(work.compared, "paragraphs compared by their words").toBeLessThanOrEqual(200);
    expect(work.cuts, "texts cut into paragraphs").toBeLessThanOrEqual(4 * PARAGRAPHS);
    expect(work.cutChars, "characters cut into paragraphs").toBeLessThanOrEqual(30 * length);
  }, 120_000);
});
