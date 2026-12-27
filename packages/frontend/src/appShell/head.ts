// The <head> every page that boots the app shares, as data. Three hand-written shells used to repeat it and drift
// (#1400 added `interactive-widget=resizes-content` to index.html only, so the phone never got it until #1412):
//   - "web":       src/pages/index.astro, what production serves (Astro build and dev), via AppHead.astro
//   - "capacitor": index.html, the Android app (vite.capacitor.config.ts)
//   - "browser":   browser.html, the local edition (vite.browser.config.ts)
// The Vite shells put `APP_HEAD_PLACEHOLDER` where the head goes and `appHeadPlugin` (./vitePlugin.ts) fills it.
// Anything that differs per shell is an option below with its reason; shell-specific scripts and boot paint stay in the shell.
// The Vite configs load this file: it imports nothing but the head's own dependency-free boot script.
import { assumedStatusBar, watchStatusBar } from "./statusBarBoot.js";
import { watchBootFailure } from "./bootFailureBoot.js";

export type AppShell = "web" | "capacitor" | "browser";

export type HeadEntry =
  | { tag: "meta"; attrs: Record<string, string> }
  | { tag: "link"; attrs: Record<string, string> }
  | { tag: "title"; text: string }
  | { tag: "script"; text: string };

interface ShellOptions {
  title: string;
  description: string;
  /** href of the tab icon; null = the shell links none (Capacitor has the app's native icon). */
  icon: string | null;
  /** href of the web app manifest; null = none (only the installable web page has one). */
  manifest: string | null;
  /** Emit `<meta name="theme-color">` (the caller supplies the light colour; the boot script then keeps it current). */
  themeColor: boolean;
  /** `apple-mobile-web-app-title`: the name under an iOS home-screen icon, only meaningful for the installable page. */
  appleTitle: string | null;
}

/** `viewport-fit=cover` is in the viewport of every shell, not an option. It lets the page draw under the notch and the system bars and makes the browser
 *  report how far they reach (`env(safe-area-inset-*)`, read once as --onden-safe-* in styles/chrome-heights.css). Without it `env()` is always 0, so
 *  where the system draws the window edge to edge (an installed web app on Android, an iPhone's home-screen app, the Android app) the top bar would sit
 *  under the status bar and nothing in the page could move it. Where the system leaves the bars their own room the insets are 0 and nothing changes. */
export const SHARED_VIEWPORT = ["width=device-width", "initial-scale=1.0", "viewport-fit=cover"] as const;
/** The keyboard rule is in the viewport of every shell, not an option: lib/editorKeyboard relies on it (decisions-ui). */
export const KEYBOARD_RULE = "interactive-widget=resizes-content";

/** The head script of every shell (statusBarBoot.js; in a shell that is never `standalone` it sets 0 and nothing changes). */
function statusBarScript(): string {
  return `(${watchStatusBar.toString()})(${assumedStatusBar.toString()})`;
}

export const APP_SHELLS: Record<AppShell, ShellOptions> = {
  web: {
    title: "Onden",
    description: "Onden knowledge website studio",
    icon: "/favicon.svg",
    manifest: "/manifest.webmanifest",
    themeColor: true,
    appleTitle: "Onden",
  },
  capacitor: {
    title: "Onden",
    description: "Onden knowledge website studio",
    icon: null,
    manifest: null,
    themeColor: false,
    appleTitle: null,
  },
  browser: {
    title: "Onden 本機版",
    description: "Onden 本機版：打開就能寫，不用伺服器，資料只存在你自己的裝置上。",
    // Relative: the browser app can be served from any folder (vite.browser.config.ts `base: "./"`).
    icon: "./favicon.svg",
    manifest: null,
    themeColor: false,
    appleTitle: null,
  },
};

/** The viewport content every shell shares; the one place the keyboard rule and the edge-to-edge request are written. */
export function viewportContent(): string {
  return [...SHARED_VIEWPORT, KEYBOARD_RULE].join(", ");
}

/** Head entries in render order. `themeColorLight` is required for (and only used by) shells with `themeColor`. */
export function appHeadEntries(shell: AppShell, themeColorLight?: string): HeadEntry[] {
  const o = APP_SHELLS[shell];
  const entries: HeadEntry[] = [
    { tag: "meta", attrs: { charset: "UTF-8" } },
    { tag: "meta", attrs: { name: "viewport", content: viewportContent() } },
    { tag: "meta", attrs: { name: "description", content: o.description } },
    { tag: "title", text: o.title },
  ];
  if (o.icon) entries.push({ tag: "link", attrs: { rel: "icon", type: "image/svg+xml", href: o.icon } });
  if (o.manifest) entries.push({ tag: "link", attrs: { rel: "manifest", href: o.manifest } });
  if (o.themeColor) {
    if (!themeColorLight) throw new Error(`appHeadEntries("${shell}") needs themeColorLight`);
    entries.push({ tag: "meta", attrs: { name: "theme-color", content: themeColorLight } });
  }
  entries.push(
    { tag: "meta", attrs: { name: "mobile-web-app-capable", content: "yes" } },
    { tag: "meta", attrs: { name: "apple-mobile-web-app-capable", content: "yes" } },
    { tag: "meta", attrs: { name: "apple-mobile-web-app-status-bar-style", content: "default" } },
  );
  if (o.appleTitle) entries.push({ tag: "meta", attrs: { name: "apple-mobile-web-app-title", content: o.appleTitle } });
  // After the viewport meta: the window's size is read at once.
  entries.push({ tag: "script", text: statusBarScript() });
  // Only the web page has the island loader and the loading screen this answers on (pages/index.astro).
  if (shell === "web") entries.push({ tag: "script", text: `(${watchBootFailure.toString()})()` });
  return entries;
}

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The head as HTML text, for the Vite shells (the Astro page renders the entries itself). */
export function renderAppHead(shell: AppShell, themeColorLight?: string): string {
  return appHeadEntries(shell, themeColorLight)
    .map((e) => {
      if (e.tag === "title") return `<title>${escapeHtml(e.text)}</title>`;
      if (e.tag === "script") return `<script>${e.text}</script>`;
      const attrs = Object.entries(e.attrs).map(([k, v]) => `${k}="${escapeHtml(v)}"`).join(" ");
      return `<${e.tag} ${attrs} />`;
    })
    .join("\n    ");
}

/** Where a Vite shell (index.html, browser.html) asks for the head. */
export const APP_HEAD_PLACEHOLDER = "<!-- app-head -->";
