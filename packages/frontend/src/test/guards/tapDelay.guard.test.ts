// The root's touch-action decides two things the owner's tablet showed (Samsung Internet):
//   - a tap is not held back for a double tap: with double-tap zoom allowed the click arrived 205–227 ms after the
//     finger lifted (2026-11-17), 4–5 ms without;
//   - two fingers never zoom the whole window (owner 2026-12-07): the toolbars ended up off screen.
// `pan-x pan-y` gives both; `manipulation` (= pan-x pan-y pinch-zoom) or `auto` would bring the window zoom back.
// The rule is one line in styles/global.css and nothing else would notice if it went away; the behaviour itself is
// measured in a real engine by e2e/browser-app/noPageZoom.mjs.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const css = readFileSync(join(FRONTEND, "src/styles/global.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the root only pans: no double-tap wait, no whole-window zoom", () => {
  it("the root element has touch-action: pan-x pan-y", () => {
    const rootRules = [...css.matchAll(/(?:^|})\s*html\s*\{([^}]*)\}/g)].map((m) => m[1]);
    const values = rootRules.flatMap((body) => [...body.matchAll(/touch-action:\s*([^;]+);/g)].map((m) => m[1].trim()));
    expect(values).toEqual(["pan-x pan-y"]);
  });
  it("no rule gives the whole page back to zooming", () => {
    expect(/(?:^|})\s*(?:html|body|\*|:root)\s*\{[^}]*touch-action:\s*(?:auto|manipulation|[^;]*pinch-zoom)/.test(css)).toBe(false);
  });
});
