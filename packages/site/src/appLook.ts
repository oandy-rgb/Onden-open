// What a site takes from the publisher's app: the two colour seeds of Settings ›
// Appearance and the note font. Saved in the design when a publish happens and
// frozen with the edition. Small on purpose: the app's boot code imports it.
import { isHexColor } from "@onden/markdown";
import { isObj } from "./isObj.js";

/** The built-in note faces (Settings › Notes › 字體), in the order the cards show them. */
export const NOTE_FONTS = ["sans", "serif", "kai", "mono"] as const;
export type NoteFont = (typeof NOTE_FONTS)[number];

/** The note faces by the app's own font tokens (styles/tokens.css). Kai and monospace also
 *  list a Chinese face behind them, so a glyph the face lacks is never a box. */
export const NOTE_FONT_STACKS: Record<NoteFont, string> = {
  serif: "var(--ac-font-serif)",
  sans: "var(--ac-font-sans)",
  kai: "var(--ac-font-kai), var(--ac-font-serif)",
  mono: "var(--ac-font-mono), var(--ac-font-sans)",
};

/** The two colours the user chooses; every colour of both themes comes out of them (palette.ts `appTokens`). */
export type AppSeed = { accent: string; paper: string };

/** The app's own seeds: what a user who changed nothing has. styles/tokens.css
 *  holds the colours `appTokens` computes from these, checked by the frontend's
 *  appColors.test.ts. */
export const DEFAULT_APP_SEED: AppSeed = { accent: "#9c3a48", paper: "#f8f4ec" };

export type AppLook = AppSeed & { font: NoteFont };
export const DEFAULT_APP_LOOK: AppLook = { ...DEFAULT_APP_SEED, font: "serif" };

/** A stored or sent look as one that is safe to write into CSS: a colour that is
 *  not `#rrggbb`, or an unknown font, is the app's default. Anything that is not
 *  a look at all is `undefined`, so the caller can fall back further. */
export function cleanAppLook(raw: unknown): AppLook | undefined {
  if (!isObj(raw)) return undefined;
  const colour = (value: unknown, fallback: string) => (typeof value === "string" && isHexColor(value) ? value.toLowerCase() : fallback);
  return {
    accent: colour(raw.accent, DEFAULT_APP_SEED.accent),
    paper: colour(raw.paper, DEFAULT_APP_SEED.paper),
    font: NOTE_FONTS.find((font) => font === raw.font) ?? DEFAULT_APP_LOOK.font,
  };
}
