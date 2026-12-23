// The deck's theme as the style the slides are drawn in (docs/architecture/
// proposals/slides-2026-10-31.md §5.1a). The colours and note font are the
// website's as it is now, under the colours chosen for slides there (nothing of
// either is copied into the note); 深色 and 紙本 fix the part the word names.
// The site's formulas turn the style into colours and sizes (@onden/site/look).

import { useMemo } from "react";
import type { SlidesTheme } from "@onden/markdown";
import { STYLE_PRESET_NAMES, cleanAppLook, cleanColorChoice, deckVars, inherit, type AppLook, type DeckStyle, type SchemeMode, type StylePresetName } from "@onden/site/look";
import { useAppSchemeMode } from "../../hooks/useAppSchemeMode";
import { publishedAppLook } from "../../lib/appLook";
import { useSiteChrome } from "../../lib/data";

/** What slides take from the website: its temperament (sizes only), light or dark, colours and note font. */
export type SiteLook = { preset: StylePresetName; scheme: SchemeMode | "system"; look: AppLook };

/** The slides' view of the stored design (the workspace chrome). `device`: this
 *  device's app look, which is what a site that never chose its own is published with. */
export function siteLookOf(chrome: Record<string, unknown> | null | undefined, device: AppLook): SiteLook {
  const style = chrome?.style as { preset?: unknown; scheme?: unknown } | undefined;
  const preset = STYLE_PRESET_NAMES.find((name) => name === style?.preset) ?? "quiet";
  const scheme = style?.scheme === "light" || style?.scheme === "dark" ? style.scheme : "system";
  const site = cleanAppLook(chrome?.app_look) ?? device;
  return { preset, scheme, look: inherit(site, cleanColorChoice(chrome?.slides_colors)) };
}

/** The style a theme draws the slides in. `appMode` is Onden's own light or dark,
 *  used where the website follows its visitor. */
export function themeStyle(theme: SlidesTheme, { preset, scheme, look }: SiteLook, appMode: SchemeMode): DeckStyle {
  if (theme === "dark") return { preset, scheme: "dark", ...look };
  // 紙本 keeps its own serif faces: that is what the word names.
  if (theme === "paper") return { preset: "paper", scheme: "light", ...look, font: null };
  return { preset, scheme: scheme === "system" ? appMode : scheme, ...look };
}
export const THEME_LABELS: Record<SlidesTheme, string> = { site: "Like my website", dark: "Dark", paper: "Paper style" };

/** The CSS variables a deck of this theme is drawn with, and the style behind them. */
export function useDeckLook(theme: SlidesTheme): { style: DeckStyle; vars: Record<string, string> } {
  const chrome = useSiteChrome();
  const appMode = useAppSchemeMode();
  return useMemo(() => {
    const style = themeStyle(theme, siteLookOf(chrome, publishedAppLook()), appMode);
    return { style, vars: deckVars(style) };
  }, [theme, chrome, appMode]);
}
