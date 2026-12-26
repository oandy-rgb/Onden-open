import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MODULE_SCREENS, READING_SECTIONS } from "../../modules";
import { TABS } from "../../settings/registry";

// e2e/browser-app/phoneTypeSizes.mjs measures a phone's text sizes on the screens this list names. A new page or
// settings page has to be added there, with the rows it lists (drawn with styles/global.css `.phone-*`) or a reason.
const screens = JSON.parse(readFileSync(resolve(process.cwd(), "e2e/browser-app/phoneScreens.json"), "utf8")) as {
  views: Record<string, unknown>;
  settings: Record<string, unknown>;
};

// The app's own views, read from where they are declared (the list has no use outside that file).
const coreViews = readFileSync(resolve(process.cwd(), "src/hooks/useUrlLocation.ts"), "utf8")
  .match(/const CORE_VIEWS[^=]*= \[([^\]]*)\]/)![1].match(/\w+/g)!;

describe("phone screens", () => {
  it("names every page of the app", () => {
    const views = new Set([...coreViews, ...MODULE_SCREENS.keys(), ...READING_SECTIONS.map((s) => s.id)]);
    expect(Object.keys(screens.views).sort(), "e2e/browser-app/phoneScreens.json views").toEqual([...views].sort());
  });
  it("names every settings page", () => {
    expect(Object.keys(screens.settings).sort(), "e2e/browser-app/phoneScreens.json settings").toEqual(TABS.map((t) => t.id).sort());
  });
});
