// The root's touch-action decides two things the owner's tablet showed (Samsung Internet):
//   - a tap is not held back for a double tap: with double-tap zoom allowed the click arrived 205–227 ms after the
//     finger lifted (2026-11-17), 4–5 ms without;
//   - two fingers never zoom the whole window (owner 2026-12-07): the toolbars ended up off screen.
// `pan-x pan-y` gives both; `manipulation` (= pan-x pan-y pinch-zoom) or `auto` would bring the window zoom back.
// The published site keeps pinch zoom for its readers (`html.onden-site`: manipulation). The values live in
// ./rootTouchRule.ts, shared with tapDelayEntries.guard.test.ts. The rule is one line in styles/global.css and nothing
// else would notice if it went away; the behaviour itself is measured in a real engine by e2e/browser-app/noPageZoom.mjs.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_ROOT_TOUCH_ACTION, SITE_ROOT_TOUCH_ACTION, touchActionsOf, withoutCssComments } from "./rootTouchRule";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const css = readFileSync(join(FRONTEND, "src/styles/global.css"), "utf8");

describe("the root only pans: no double-tap wait, no whole-window zoom", () => {
  it("the root element has touch-action: pan-x pan-y", () => {
    expect(touchActionsOf(css, "html")).toEqual([APP_ROOT_TOUCH_ACTION]);
  });
  it("the published site's root keeps pinch zoom for its readers, still without the double-tap wait", () => {
    expect(touchActionsOf(css, "html.onden-site")).toEqual([SITE_ROOT_TOUCH_ACTION]);
  });
  it("no other root rule gives the app back to zooming", () => {
    expect(/(?:^|})\s*(?:html|body|\*|:root)\s*\{[^}]*touch-action:\s*(?:auto|manipulation|[^;]*pinch-zoom)/.test(withoutCssComments(css))).toBe(false);
  });
});
