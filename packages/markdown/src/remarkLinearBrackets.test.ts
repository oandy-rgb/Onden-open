// remarkLinearBrackets is a speed rule: it must not change any output (#3255). The oracle is the same parse without it,
// on inputs made mostly of what it looks at: brackets, images, link ends, reference and footnote definitions.

import { describe, expect, it } from "vitest";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { unified, type PluggableList } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { remarkCjkEmphasis } from "./cjkEmphasis.js";
import { ondenMarkdown } from "./full.js";
import { remarkLinearBrackets } from "./remarkLinearBrackets.js";
import { remarkOndenWikiLink } from "./remarkWikiLinkLinear.js";
import { PROPS_SEED } from "./test/helpers/propsConfig";

const ATOMS = [
  "[", "[", "[", "]", "]", "]", "![", "![", "](", "](u)", "][", "[]", "[a]", "[^a]", "^a", "^", "!", "(", ")", "u", "a", " ", " ", "\n", "\n\n",
  "\\", "`", "*", "**", "_", "~~", "$", "|", "-", "<", ">", "&amp;", "&", "\"", "中", "。", "[[", "]]", "{", "}", "::", "> ", "- ", "# ",
  "\n[a]: /x 't'\n", "\n\n[^a]: note\n\n", "www.a.com", "http://a.b/", "x@y.co", "| a |\n| - |\n", "> [!note] ",
];

// A seeded generator, so a failure names an input that can be reproduced.
let seed = PROPS_SEED;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
function body(): string {
  let out = "";
  const length = 1 + Math.floor(rand() * 80);
  while (out.length < length) out += ATOMS[Math.floor(rand() * ATOMS.length)];
  return out;
}

const PARSE: PluggableList = [remarkCjkEmphasis, remarkGfm, remarkMath, remarkOndenWikiLink];
const tree = (plugins: PluggableList) => {
  const parser = unified().use(remarkParse).use(plugins);
  return (text: string) => parser.parse(text);
};
const published = ondenMarkdown({ profile: "published", math: false, wikilinkHref: () => "" });
const page = (plugins: PluggableList) => {
  const processor = unified().use(remarkParse).use(plugins).use(remarkRehype, published.remarkRehypeOptions).use(published.rehypePlugins).use(rehypeStringify);
  return (text: string) => String(processor.processSync(published.prepare(text)));
};
const gate = unified().use(remarkLinearBrackets).freeze().data("micromarkExtensions")!;
const html = (extensions: typeof gate) => (text: string) =>
  micromark(text, { allowDangerousHtml: true, extensions: [gfm(), ...extensions], htmlExtensions: [gfmHtml()] });

const readers: Record<string, [(text: string) => unknown, (text: string) => unknown]> = {
  "commonmark tree": [tree([]), tree([remarkLinearBrackets])],
  "full tree": [tree(PARSE), tree([remarkLinearBrackets, ...PARSE])],
  "micromark gfm html": [html([]), html(gate)],
  "published page": [page(published.remarkPlugins.filter((plugin) => plugin !== remarkLinearBrackets)), page(published.remarkPlugins)],
};

/** What the read gave: the same failure counts as the same output (a few bodies throw with or without the rule). */
function outcome(read: (text: string) => unknown, text: string): unknown {
  try {
    return read(text);
  } catch (error) {
    return `threw ${String(error)}`;
  }
}

describe("remarkLinearBrackets changes no output", () => {
  it("is in the render pipeline the comparison removes it from", () => {
    expect(published.remarkPlugins).toContain(remarkLinearBrackets);
  });

  it("parses random bracket-heavy bodies as without it", () => {
    for (let i = 0; i < 1500; i++) {
      const text = body();
      for (const [name, [without, with_]] of Object.entries(readers)) {
        expect(outcome(with_, text), `${name} #${i} (PROPS_SEED=${PROPS_SEED}) ${JSON.stringify(text)}`).toEqual(outcome(without, text));
      }
    }
  }, 600_000);
});
