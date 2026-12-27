// @vitest-environment node
// Guard: no rule styles "anything" under an element chosen by :has(). `.a:not(:has(.b)) > *` names no class or tag for
// what it styles, so the browser cannot tell which elements a change may affect and restyles the whole document for
// every element added or removed anywhere (a scrolling PDF adds them all the time). Name the elements, or let the
// component say its state with a class.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { cssFiles } from "./allowlist/cssFiles";
import { SRC } from "./sources";

/** A selector with :has() on one element and `*` as a later one. */
function hasThenAnything(selector: string): boolean {
  // What is inside parentheses is not the chain of elements: fold it away, `:has(…)` leaving the mark HAS.
  let chain = selector.replaceAll(":has(", "HAS(");
  for (let before = ""; before !== chain;) {
    before = chain;
    chain = chain.replace(/\([^()]*\)/g, (inside) => (inside.includes("HAS") ? "HAS" : "")).replace(/\[[^\]]*\]/g, "[]");
  }
  return chain.split(",").some((one) => {
    const compounds = one.trim().split(/\s*[>+~]\s*|\s+/);
    return compounds.at(-1)!.includes("*") && compounds.slice(0, -1).some((compound) => compound.includes("HAS"));
  });
}

describe("CSS :has() keeps what it restyles small", () => {
  it("catches the shape, and leaves a named subject alone", () => {
    expect(hasThenAnything(".a:not(:has(.b)) > *")).toBe(true);
    expect(hasThenAnything(".a:has(> .b) *::before, .c")).toBe(true);
    expect(hasThenAnything(".a:has(> .b) > .c")).toBe(false);
    expect(hasThenAnything(".a > *:has(.b)")).toBe(false);
    expect(hasThenAnything(".a:has(> *) .c")).toBe(false);
  });

  it("no stylesheet of the app has it", () => {
    const bad: string[] = [];
    for (const file of cssFiles()) {
      postcss.parse(readFileSync(file, "utf8")).walkRules((rule) => {
        if (rule.selector.includes(":has(") && hasThenAnything(rule.selector)) bad.push(`${relative(SRC, file)}: ${rule.selector}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
