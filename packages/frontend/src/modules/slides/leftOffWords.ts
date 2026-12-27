// The words for what a layout leaves off (arrangeSlide): short names for the screen, the whole of it for the notes.
import type { LeftOff } from "./arrange";

const LONGEST = 24;
const NAMES: Partial<Record<LeftOff["kind"], string>> = { image: "Picture", embed: "Embedded content", code: "Code", math: "Formula", table: "Table" };
type Say = (key: string) => string;

const nameOf = (kind: LeftOff["kind"], t: Say) => t(NAMES[kind] ?? "Other content");

/** One short name each: its first words, or its kind's name when its words would not say what it is. */
export const leftOffNames = (left: readonly LeftOff[], t: Say): string[] =>
  left.map(({ kind, text }) => {
    const words = text.split("\n").join(" ");
    if (!words || NAMES[kind]) return nameOf(kind, t);
    return words.length > LONGEST ? `${[...words].filter((_, i) => i < LONGEST).join("")}…` : words;
  });

/** Everything left off, whole, for the speaker notes. */
export const leftOffNotes = (left: readonly LeftOff[], t: Say): string =>
  [t("Not on this slide:"), ...left.map(({ kind, text }) => (NAMES[kind] ? [`${nameOf(kind, t)}:`, text].filter(Boolean).join("\n") : text))].join("\n");
