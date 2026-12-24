/** A callout's paragraph spacing in a note preview must not depend on which stylesheet loaded last: MarkdownRenderer.css
 *  and noteText.css arrive in separate lazy chunks, in an order that follows what else the note pulls in. So the note
 *  sheet's rule has to outrank `.callout p` (jsdom does not rank specificity, hence the sheets are read as text). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type Rule } from "postcss";
import { expect, it } from "vitest";

const margin = (file: string, selector: string): string | undefined => {
  let found: string | undefined;
  postcss.parse(readFileSync(join(__dirname, "../components", file), "utf8")).walkRules((rule: Rule) => {
    if (rule.selector === selector) rule.walkDecls("margin", (decl) => { found = decl.value; });
  });
  return found;
};

it("gives a callout paragraph the note's spacing by specificity, not by load order", () => {
  const preview = ":is(.obsidian-preview, .obsidian-preview--md)";
  expect(margin("MarkdownRenderer.css", ".callout p")).toBeDefined(); // the rule it has to beat (0,1,1)
  // (0,3,1): a preview class, .callout and the :not() class. The title keeps its own margin.
  expect(margin("noteText.css", `${preview} .callout p:not(.callout-title)`)).toBe(margin("noteText.css", `${preview} :is(p, li)`));
});
