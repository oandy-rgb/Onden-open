// The shell's chrome heights (top bar, phone bottom bar, sync strip) are written in ONE place: the :root block in
// styles/chrome-heights.css (the stylesheet that loads at boot; a component's own stylesheet may arrive after the screens that read them) (--ac-topbar-height, --ac-mobile-nav-height, --ac-mobile-dock-base ...). A screen, a note's PDF or handwriting page
// or a docked panel that has to fit between them reads those; a number of its own goes stale the day a bar changes — the PDF note's host was
// `calc(100dvh - 238px)` (the desktop's chrome) and on a phone its toolbar sat behind the bottom bar (owner's phone, 2026-11-17).
//
// Fails on a new `100dvh - <n>px` (also vh / svh) or on the bottom bar's 56px next to the safe-area inset, in any stylesheet but the one that
// defines them. What cannot move yet is listed with its reason; the list may only shrink (a fixed entry must be deleted: see the last test).
import { describe, expect, it } from "vitest";
import { relative } from "node:path";
import { SRC, cssFiles, readSource } from "./sources";

const DEFINES_CHROME = "styles/chrome-heights.css"; // loads at boot; MobileNav.css only overrides --ac-mobile-sync-strip-height while the strip shows
const VIEWPORT_MINUS_PX = /(?:100dvh|100svh|100vh)\s*-\s*(\d+(?:\.\d+)?)px/g;
const BOTTOM_BAR_PX = /(?:calc\(\s*56px\s*\+\s*var\(\s*--onden-safe-bottom|-\s*56px\s*-\s*var\(\s*--onden-safe-bottom)/g;

/** Every literal in the stylesheets as "<file>: <text>", comments blanked (prose that names a number is not a use of it). */
function literals(): Map<string, number> {
  const found = new Map<string, number>();
  for (const file of cssFiles(".")) {
    const rel = relative(SRC, file).split("\\").join("/");
    if (rel === DEFINES_CHROME) continue;
    const text = readSource(file).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    for (const m of text.matchAll(VIEWPORT_MINUS_PX)) found.set(`${rel}: 100dvh - ${m[1]}px`, (found.get(`${rel}: 100dvh - ${m[1]}px`) ?? 0) + 1);
    for (const m of text.matchAll(BOTTOM_BAR_PX)) {
      // Keyed by what the list below has always said (the inset used to be written `env(safe-area-inset-bottom)`; now it is the property that wraps it).
      const key = `${rel}: ${m[0].replace(/\s+/g, " ").replace("var(--onden-safe-bottom", "env(safe-area-inset-bottom")}`;
      found.set(key, (found.get(key) ?? 0) + 1);
    }
  }
  return found;
}

/** What still writes its own number, and why it is not the shell's chrome. Each entry: how many times the file has it → why. */
// ratchet:list OWN_VIEWPORT_NUMBERS
const OWN_VIEWPORT_NUMBERS: Record<string, string> = {
  "components/ui/ui.css: 100dvh - 16px": "popover margin to the window edge (own size, no bar involved)",
  "components/CanvasMode.css: 100dvh - 96px": "the board's add-popover room: its own margins",
  "components/OverviewEditor.css: 100dvh - 96px": "a floating panel's room: its own margins",
  "styles/global.css: 100dvh - 96px": "a floating panel's room: its own margins",
  "components/FailedWriteRecovery.css: 100dvh - 32px": "the recovery panel's margins to the window edge plus the safe areas (own size)",
  "settings/ai/ai.css: 100dvh - 24px": "the AI dialog's margin to the window edge (own size)",
  "modules/slides/presentation.css: 100dvh - 150px": "a slide's room under the presentation's own controls (16:9 box)",
  "components/ObsidianImport.css: 100dvh - 280px": "legacy textarea editor floor: chrome plus the note's own header, no fill contract",
  "components/ObsidianImport.css: 100dvh - 238px": "editor floor (min-height) for a note's text: chrome plus the note's own header; a floor, the editor grows",
  "components/ObsidianImport.css: 100dvh - 304px": "markdown preview floor: the same, a floor",
  "styles/global.css: 100dvh - 304px": "CodeMirror floor: the same, a floor",
  "styles/global.css: 100dvh - 45px": "phone workspace grid floor: its own 45px (the note page hides the top bar); the grid's owner decides what it should read",
  "components/ReadingScreen.css: 100dvh - 48px": "the reading screen and the RSS reader keep their own bar numbers until the full-stack rssReader spec is shown to pass with the variable form (it went red when they were switched)",
  "components/ReadingScreen.css: - 56px - env(safe-area-inset-bottom": "same: reading screen, phone",
  "modules/rss/RssReaderPanel.css: 100dvh - 48px": "same: RSS reader, computer",
  "modules/rss/RssReaderPanel.css: - 56px - env(safe-area-inset-bottom": "same: RSS reader, phone",
  "styles/global.css: 100dvh - 180px": "graph panel and note panels on a phone: top chrome plus their own header, no fill contract (twice)",
};

describe("chrome heights are written once", () => {
  const found = literals();

  it("no stylesheet but chrome-heights.css writes the bar's number: new literals are read off the --ac-topbar-height / --ac-mobile-* properties", () => {
    const fresh = [...found.keys()].filter((key) => !(key in OWN_VIEWPORT_NUMBERS));
    expect(fresh, "write calc(100dvh - var(--ac-topbar-height) - var(--ac-mobile-dock-base)) (styles/chrome-heights.css) instead of a number").toEqual([]);
  });

  it("every listed leftover is still there: fix one and delete its line, the list only shrinks", () => {
    const gone = Object.keys(OWN_VIEWPORT_NUMBERS).filter((key) => !found.has(key));
    expect(gone).toEqual([]);
  });

  it("the chrome properties are defined in the one place (chrome-heights.css); MobileNav.css only sets the strip's height and the bar's room", () => {
    const css = readSource(`${SRC}/${DEFINES_CHROME}`);
    for (const name of ["--ac-topbar-height", "--ac-workspace-height", "--ac-page-height", "--ac-mobile-bar-room", "--ac-mobile-nav-height", "--ac-mobile-sync-strip-height", "--ac-mobile-dock-base", "--ac-mobile-nav-capture-reach", "--ac-mobile-note-topbar-height"]) expect(css, name).toMatch(new RegExp(`${name}:`));
    const NAMES = /--ac-(?:topbar-height|workspace-height|page-height|mobile-bar-room|mobile-nav-height|mobile-sync-strip-height|mobile-dock-base|mobile-nav-capture-reach|mobile-note-topbar-height)\s*:/;
    const elsewhere = cssFiles(".").filter((file) => !file.endsWith(DEFINES_CHROME) && !file.endsWith("components/MobileNav.css")).filter((file) => NAMES.test(readSource(file)));
    expect(elsewhere).toEqual([]);
    const nav = readSource(`${SRC}/components/MobileNav.css`).replace(/\/\*[\s\S]*?\*\//g, "");
    expect([...nav.matchAll(/(--ac-(?:topbar-height|workspace-height|page-height|mobile-bar-room|mobile-nav-height|mobile-sync-strip-height|mobile-dock-base|mobile-nav-capture-reach|mobile-note-topbar-height))\s*:/g)].map((m) => m[1])).toEqual(["--ac-mobile-sync-strip-height", "--ac-mobile-bar-room"]);
  });

  it("a note's PDF / handwriting host takes what the column has left: no height taken off the viewport", () => {
    const css = readSource(`${SRC}/components/OverviewEditor.css`).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = css.match(/\.obsidian-tiptap-wrap\.obsidian-tiptap-wrap--media\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/flex:\s*1 1 auto/);
    expect(rule).not.toMatch(/dvh|vh|height:\s*calc/);
  });
});
