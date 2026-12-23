import { storedColorBg } from "../lib/appColors";
import { onPageUnderSystemBarsChange, pageUnderSystemBars, setMeta } from "../lib/documentAccess";

/**
 * The browser / status-bar colour (`<meta name="theme-color">`) for each
 * resolved theme. One source: the boot script in pages/index.astro reads these
 * values (define:vars) to avoid a flash, and applyThemeMode (settings/registry)
 * writes them on every theme change after boot — including OS flips in
 * "system" mode. They match the page colour (`--ac-bg`, light and dark) in
 * styles/tokens.css; test/themeColorMeta.test.ts checks that they agree.
 * A user's own colours (lib/appColors) have their own page colour, which wins.
 */
export const THEME_COLORS = {
  light: "#f8f4ec",
  dark: "#1c1a17",
} as const;

/** Point the system's bars at the app's `theme`: `<meta name="theme-color">` (the colour of `theme`, creating the tag
 *  when the page has none, as in the Capacitor entry index.html) for a browser, and in the Android app the style of the
 *  status and navigation bars. No-op outside the browser. */
export function setThemeColorMeta(theme: "light" | "dark"): void {
  setMeta("theme-color", storedColorBg(theme) ?? THEME_COLORS[theme]);
  void styleNativeBars(theme);
}

/** Capacitor styles the app's bars after the SYSTEM's light or dark until told otherwise, so a dark app on a light
 *  system gets a pale navigation bar below it and dark icons above it. Its SystemBars plugin keeps what it is told
 *  across configuration changes. A browser has no such call (@capacitor/core is loaded here only to ask).
 *  Only when the page is drawn under the bars (a system inset above 0): otherwise (a WebView before 140, Android
 *  before 14) the native layer pads them with the SYSTEM theme's window colour, which `setStyle` resets each call,
 *  so app-coloured icons on that colour could vanish; there the native default stays. */
let capacitor: Promise<typeof import("@capacitor/core")> | null = null; // loaded once, so changes arrive in order
/** The theme last asked for. At boot it is applied before the first paint, while the page is not yet under the bars
 *  (the app pads them itself until then), so it is styled again when the page comes to lie under them. */
let wanted: "light" | "dark" | null = null;
let watching = false;
async function styleNativeBars(theme: "light" | "dark"): Promise<void> {
  wanted = theme;
  try {
    const { Capacitor, SystemBars, SystemBarsStyle } = await (capacitor ??= import("@capacitor/core"));
    if (!Capacitor.isNativePlatform()) return;
    if (!watching) {
      watching = true;
      onPageUnderSystemBarsChange((under) => { if (under && wanted) void styleNativeBars(wanted); });
    }
    // `Dark` = light icons for a dark background.
    if (pageUnderSystemBars()) await SystemBars.setStyle({ style: theme === "dark" ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
  } catch { /* an app built before SystemBars: the bars stay as the system has them */ }
}
