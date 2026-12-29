// The system's insets (status bar, notch, gesture bar, rounded corners) are read in ONE place: the :root block of
// styles/chrome-heights.css turns `env(safe-area-inset-*)` into --onden-safe-top / -right / -bottom / -left, and every stylesheet reads those.
// A stylesheet that writes `env(safe-area-inset-…)` itself is how the top bar came to sit under an installed app's status bar while the
// phone's bottom bar had its own copy for years: a new surface has no list to forget to join, and a test (e2e/browser-app/safeArea.mjs)
// can set the four properties to look at a window that has insets, which it cannot do for `env()`.
import { describe, expect, it } from "vitest";
import { relative } from "node:path";
import { SRC, cssFiles, readSource } from "./sources";

const DEFINES = "styles/chrome-heights.css";
/** Stylesheets of the published site (scripts/check-app-css.mjs SITE_ONLY): the site's own pages load without chrome-heights.css, so they read env() themselves. */
const SITE_STYLESHEETS = new Set(["components/siteFrame/sitePreview.css"]);
const ENV_INSET = /env\(\s*safe-area-inset-[a-z]+/g;
const SIDES = ["top", "right", "bottom", "left"] as const;

/** A rule that pins something to a window edge (`position: fixed | sticky` with `top|bottom|left|right|inset: 0`) sits under the status bar or the gesture bar
 *  unless it reads an inset (var(--onden-safe-*)) or a height built from one. These are the ones that need not, each for the reason given: they stick inside
 *  a scroller of their own (so the edge is that scroller's, which a yielding ancestor already keeps clear of the bars) or fill the window as a backdrop.
 *  Only ever shorter (a new one joins by reading the inset instead). */
const ZERO_EDGE_OK: Record<string, string> = {
  "components/InfoTagsTab.css .info-panel-tabs": "sticks in the info pane's own scroller",
  "components/MemberList.css .tag-member-table thead th": "table header in its own scroller",
  "components/collections/CollectionView.css .cv-table th": "table header in its own scroller",
  "components/history/WorkspaceHistory.css .wh-rewind-actions": "bottom of the rewind body's own scroller",
  "components/siteFrame/siteReading.css .s-space-panel": "the published site's wide reading layout: sticks to the top of the page in a browser window. A published page's viewport has no viewport-fit=cover (packages/markdown/src/siteHead.test.ts pins it), so the browser keeps the content clear of the status bar and notch itself and env(safe-area-inset-top) is 0; the narrow layout is not sticky",
  "components/ui/ui.css .pane-resizer--inspector": "zero-height handle at the top of the pane; its strip is --ac-workspace-height tall",
  "components/ui/ui.css .ui-sheet-backdrop": "fills the window as a scrim; nothing in it is pressed",
  "components/viewTabs/ViewTabs.css .overview-workspace .obsidian-tiptap-wrap--media .pdf-node > .pdf-node-bar": "the pen bar under a note's page, stuck to the bottom of the note column's own scroller, which the workspace height already ends above the bottom nav and the inset",
  "lib/editorFind.css .note-find": "sticks at the top of the note's scroller (a phone's note strip, which already yields, is above it)",
  "modules/daily/day/day.css .tg-head": "head of the timeline's own scroller",
  "modules/daily/day/external/external.css .ext-allday": "inside the timeline's own scroller",
  "modules/website/phone/PhoneHomeStudio.css .ph-top": "top of .ph-studio, a scroller of its own below the bars",
  "modules/website/setup/SiteSetup.css .ss-picker__actions": "bottom of the picker's own scroller",
  "modules/website/studio/HomeStudio.css .hs-tabs": "top of the studio's own scroller",
  "styles/sidebar.css .sb-tagtree-heading--section": "heading in the sidebar's own scroller",
};

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

describe("safe-area insets are read once", () => {
  it("no stylesheet but chrome-heights.css writes env(safe-area-inset-*): read var(--onden-safe-top|right|bottom|left)", () => {
    const found: string[] = [];
    for (const file of cssFiles(".")) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (rel === DEFINES || SITE_STYLESHEETS.has(rel)) continue;
      const hits = strip(readSource(file)).match(ENV_INSET);
      if (hits) found.push(`${rel}: ${hits.length}`);
    }
    expect(found, "write var(--onden-safe-top) (styles/chrome-heights.css) instead of env(safe-area-inset-top)").toEqual([]);
  });

  it("chrome-heights.css defines the four properties from env() with a 0 fallback", () => {
    const css = strip(readSource(`${SRC}/${DEFINES}`));
    // The top one has one more source, the assumed status bar, which only counts while env() is 0 (appShell/head.ts). Exactly this form.
    expect(css).toContain("--onden-safe-top: max(env(safe-area-inset-top, 0px), calc(var(--onden-assumed-safe-top, 0px) - env(safe-area-inset-top, 0px) * 1000));");
    expect(css).toContain("--onden-safe-bottom: max(env(safe-area-inset-bottom, 0px), calc(var(--onden-assumed-safe-bottom, 0px) - env(safe-area-inset-bottom, 0px) * 1000));");
    // Both are a max(…): declared as a length, or a script reading them gets that text instead of the px.
    for (const side of ["top", "bottom"]) expect(css).toMatch(new RegExp(`@property --onden-safe-${side} \\{\\s*syntax: "<length>";`));
    for (const side of SIDES.filter((s) => s !== "top" && s !== "bottom")) {
      expect(css, `--onden-safe-${side}`).toMatch(new RegExp(`--onden-safe-${side}:\\s*env\\(\\s*safe-area-inset-${side}\\s*,\\s*0px\\s*\\)`));
    }
  });

  it("the top bar's height includes the top inset, so everything that sits below it moves down with it", () => {
    const css = strip(readSource(`${SRC}/${DEFINES}`));
    expect(css).toMatch(/--ac-topbar-height:\s*calc\(\s*48px\s*\+\s*var\(--onden-safe-top\)\s*\)/);
  });

  it("a rule that pins something to a window edge reads an inset, or is listed with the reason it need not", () => {
    const missing: string[] = [];
    const used = new Set<string>();
    for (const file of cssFiles(".")) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (SITE_STYLESHEETS.has(rel)) continue;
      for (const m of strip(readSource(file)).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const body = m[2]!;
        if (!/position:\s*(fixed|sticky)/.test(body) || /--onden-safe-|--ac-topbar-height|--ac-workspace-height/.test(body)) continue;
        const zero = [...body.matchAll(/(?<![\w-])(top|bottom|left|right|inset(?:-block|-inline)?(?:-start|-end)?)\s*:\s*([^;]+)/g)]
          .some(([, , v]) => /^0(px)?(\s+0(px)?){0,3}\s*(!important)?$/.test(v!.trim()));
        if (!zero) continue;
        const key = `${rel} ${m[1]!.trim().split(/\s+/).join(" ").split(",").pop()!.trim()}`;
        if (ZERO_EDGE_OK[key]) used.add(key); else missing.push(key);
      }
    }
    expect(missing, "read var(--onden-safe-*) for the edge (styles/chrome-heights.css), or list it in ZERO_EDGE_OK with the reason").toEqual([]);
    expect(Object.keys(ZERO_EDGE_OK).filter((k) => !used.has(k)), "listed but no longer there: remove it from ZERO_EDGE_OK").toEqual([]);
  });
});
