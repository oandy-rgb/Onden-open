import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The press dip is a `transform`, and some buttons are placed by their own `transform` (the map's pins, a board's fold
// button). If the global rule outranks a class, pressing such a button moves it away and the click is lost.
// The behaviour in a real engine: e2e/browser-app/mapPage.mjs.
const css = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the global press rule", () => {
  it("never outranks a button's own transform", () => {
    const pressed = [...css.matchAll(/(?:^|\})\s*([^{}@]*button[^{}]*:active[^{}]*)\{([^}]*transform:[^}]*)\}/g)].map((m) => m[1]!.trim());
    expect(pressed).toEqual([":where(button:active:not(:disabled))"]);
  });
});
