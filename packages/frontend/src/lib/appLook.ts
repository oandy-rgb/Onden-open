// The look this person's app has on this device, to publish the site with: the two colour
// seeds of Settings › Appearance and the note font. Readers have no access to a font that is
// installed on the publisher's computer, so such a choice becomes the built-in face nearest it.
import { DEFAULT_APP_SEED, type AppLook, type NoteFont } from "@onden/site/appLook";
import { readStoredColors } from "./appColors";
import { readFontStacks, readNoteFont } from "./fontStacks";

/** The built-in face nearest to a font stack, told by the name of its first family. */
function nearestNoteFont(stack: string): NoteFont {
  const first = (stack.split(",")[0] ?? "").toLowerCase();
  if (/mono|code|consolas|courier|menlo/.test(first)) return "mono";
  if (/kai|楷|wenkai/.test(first)) return "kai";
  if (/sans|gothic|黑|hei|system-ui/.test(first)) return "sans";
  return /serif|ming|song|明|宋|times|georgia|garamond|book/.test(first) ? "serif" : "sans";
}

export function publishedAppLook(): AppLook {
  const colors = readStoredColors();
  const custom = readFontStacks().body;
  return {
    accent: colors?.accent ?? DEFAULT_APP_SEED.accent,
    paper: colors?.paper ?? DEFAULT_APP_SEED.paper,
    font: custom ? nearestNoteFont(custom) : readNoteFont(),
  };
}
