// The phone's notes list tells a note from a folder by light alone (OverviewSidebar.css): the note's dimmer name
// still has to be readable on the list's background in both themes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(process.cwd(), "src", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (color: number[]) => {
  const [r, g, b] = color.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The theme's own block of tokens.css: the one that writes --ac-ink. Light first, then dark. */
const themes = [...read("styles/tokens.css").matchAll(/\{([^{}]*--ac-ink:[^{}]*)\}/g)].map((m) => m[1]);
const token = (block: string, name: string) => rgb(block.match(new RegExp(`--ac-${name}:\\s*(#[0-9a-fA-F]{6})`))![1]);

describe("a note's name in the phone's notes list", () => {
  const share = Number(read("components/OverviewSidebar.css").match(/color-mix\(in srgb, var\(--ac-ink\) (\d+)%, var\(--ac-muted\)\)/)![1]) / 100;

  it("finds both themes", () => expect(themes.length).toBeGreaterThanOrEqual(2));

  it.each(themes.map((block, i) => [i, block] as const))("theme %i: at least 4.5:1 on the list, and dimmer than a folder's", (_, block) => {
    const ink = token(block, "ink");
    const muted = token(block, "muted");
    const note = ink.map((v, i) => v * share + muted[i] * (1 - share));
    for (const ground of [token(block, "bg"), token(block, "surface")]) {
      expect(contrast(note, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, ground) / contrast(note, ground)).toBeGreaterThan(1.3);
    }
  });
});
