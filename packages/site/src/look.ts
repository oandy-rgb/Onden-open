// The site's look, for anything that is not a website page (the slides view).
// A narrow door into style.ts, palette.ts and the choices over them: the formulas stay where the
// published site already reads them, so nothing here can change what a site
// looks like (look.golden.test.ts keeps styleCss's output byte for byte).
// No React, no Puck, no registry and no validation here: the slides code may
// import this entry and nothing else of @onden/site (look.guard.test.ts).
import { NOTE_FONT_STACKS, type NoteFont } from "./appLook.js";
import { appTokens } from "./palette.js";
import { STYLE_PRESETS, SCALE_STEPS, pageColorVars, styleVars, type SchemeMode } from "./style.js";
import type { StylePresetName } from "./design.js";

export {
  ACCENT_SWATCHES, DEFAULT_ACCENT, FONT_STACKS, SPACE_LINES, STYLE_PRESETS, STYLE_PRESET_NAMES,
  colorVars, contrastRatio, schemeColors, stepRange, styleVars,
  type SchemeColors, type SchemeMode, type StylePreset,
} from "./style.js";
export type { FontKind, SiteStyle, StylePresetName } from "./design.js";
export { cleanAppLook, DEFAULT_APP_LOOK, type AppLook, type AppSeed, type NoteFont } from "./appLook.js";
export { cleanColorChoice } from "./choices.js";
export { inherit } from "./inherit.js";

/** What a deck is drawn with: the type scale of a temperament, light or dark (a projector
 *  never "follows the visitor"), the two colour seeds, and a note font (`null`: the temperament's own). */
export type DeckStyle = { preset: StylePresetName; scheme: SchemeMode; accent: string; paper: string; font: NoteFont | null };

/** The slide canvas in logical px. One logical px is half a point in a PPTX
 *  (13.333in = 960pt = 1920px). */
export const DECK_CANVAS = { width: 1920, height: 1080 } as const;

/** Body text on a slide is the site's base size times this (17px → 43px, about 21pt: readable from the back of a room). */
const DECK_BASE_SCALE = 2.5;
/** Body text never goes below 14pt (28px) and titles (step 2) never below 48px. */
export const DECK_MIN_BODY_PX = 28;
export const DECK_MIN_TITLE_PX = 48;

const px = (n: number) => `${+n.toFixed(2)}px`;

/** The slide's own type scale: the same `--s-*` names and formula as the old
 *  temperaments (`styleVars`), at fixed px for the 1920×1080 canvas instead of fluid with
 *  the viewport. Colours and note font are what a page of the site has for the same seeds
 *  (`pageColorVars`), so a slide and a page are one family.
 *  Step −1 is the one level a crowded slide may shrink to, so it keeps the
 *  body floor; step 0 is the body and step 2 the title. */
export function deckVars(style: DeckStyle): Record<string, string> {
  const preset = STYLE_PRESETS[style.preset];
  const base = Math.round(preset.base * DECK_BASE_SCALE);
  const look = { accent: style.accent, paper: style.paper, font: style.font ?? "serif" };
  const vars: Record<string, string> = {
    ...styleVars({ preset: style.preset, accent: style.accent, scheme: style.scheme }, { mode: style.scheme }),
    ...pageColorVars(style.scheme, look),
    ...(style.font && { "--s-font-h": NOTE_FONT_STACKS[style.font], "--s-font-b": NOTE_FONT_STACKS[style.font] }),
  };
  for (const n of SCALE_STEPS) {
    const size = base * preset.ratio ** n;
    vars[n === 0 ? "--s-base" : `--s-step${n}`] = px(n < 0 ? Math.max(DECK_MIN_BODY_PX, size) : size);
  }
  Object.assign(vars, coverVars(style));
  return vars;
}

/** What the cover, the section slides and the text over a full picture are painted with. On light it is the accent
 *  with its own label colour, as the site's button. On dark the bright accent with dark ink looked like a light slide
 *  in a dark deck, so it is the accent's soft step with the scheme's own text colour on it.
 *  The text on it is held to the same contrast as the body text (look.test.ts). */
function coverVars(style: DeckStyle): Record<string, string> {
  const c = appTokens(style.accent, style.paper, style.scheme);
  return style.scheme === "dark"
    ? { "--s-cover": c["accent-soft"], "--s-cover-text": c.ink }
    : { "--s-cover": c.accent, "--s-cover-text": c["accent-ink"] };
}
