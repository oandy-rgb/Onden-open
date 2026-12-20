import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
// Where the rule of tapDelay.guard.test.ts reaches. That guard checks the rule is in styles/global.css; this one checks every page
// the product serves to a finger loads that stylesheet — a page that does not has taps 0.2 s late again (measured on the owner's
// tablet, 2026-11-17: 205–227 ms against 4–5 ms without double-tap zoom on the root). Which values count is ./rootTouchRule.ts.
//
// Entries (each is a document someone opens on a tablet):
//   cloud app + desktop app (the same Astro build)   src/pages/index.astro
//   Capacitor/Android build                          src/main.tsx (via index.html)
//   browser version                                  src/browserApp/main.tsx (via browser.html)
//   published site, served and its static copy       src/components/SiteLayout.astro (the static copy is made from the served pages' own assets)
// Not found yet (red today, listed with `it.fails` so the day they get the rule the test says so and the line is deleted):
//   the not-found page                               src/pages/404.astro: its own inline style only
//   the single-note HTML export (a file a person    packages/backend/.../singleNoteHtml.ts: its own CSS (css.ts buildNoteExportCss)
//   opens in a browser, often on a tablet)
// 2026-11-17: found by reading each entry's imports, then confirmed by loading the built browser version and the served site
// (e2e/browser-app/dayWalk.mjs step 1 reads `touch-action` on the root of what it opened).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hasTapRule } from "./rootTouchRule";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const text = (path: string) => readFileSync(join(FRONTEND, path), "utf8");
/** The page's own source with comments taken out, so a word in a comment does not count. */
const code = (path: string) => text(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const importsGlobalCss = (path: string) => /import\s+["'](?:\.\.?\/)+(?:styles\/)?global\.css["']/.test(code(path));

describe("every page served to a finger loads the stylesheet that has the tap rule", () => {
  it("the stylesheet itself has it (tapDelay.guard.test.ts is the one that holds the rule)", () => {
    expect(hasTapRule(text("src/styles/global.css"))).toBe(true);
  });
  for (const [what, path] of [
    ["the cloud and desktop app", "src/pages/index.astro"],
    ["the Android build", "src/main.tsx"],
    ["the browser version", "src/browserApp/main.tsx"],
    ["the published site and its static copy", "src/components/SiteLayout.astro"],
  ] as const) {
    it(`${what} (${path}) imports styles/global.css`, () => { expect(importsGlobalCss(path)).toBe(true); });
  }

  // Expected to fail until they get the rule. When one starts to pass, Vitest reports it: delete its line here.
  itFailsBecause(/404\.astro has no tap rule/)("the not-found page (src/pages/404.astro) loads global.css or says the tap rule itself", () => {
    expect(importsGlobalCss("src/pages/404.astro") || hasTapRule(text("src/pages/404.astro")), "404.astro has no tap rule").toBe(true);
  });
  itFailsBecause(/the export CSS has no tap rule/)("the single-note HTML export's own CSS (backend publishing/css.ts) says the tap rule", () => {
    const css = readFileSync(join(FRONTEND, "../backend/src/modules/website/publishing/css.ts"), "utf8");
    expect(hasTapRule(css), "the export CSS has no tap rule").toBe(true);
  });
});
