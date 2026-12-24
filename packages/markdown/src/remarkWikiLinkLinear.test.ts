// remarkWikiLinkLinear.ts replaces remark-wiki-link's micromark rule with a linear one. It must read exactly the same
// links, so every body here is parsed both ways and the whole trees (with positions) are compared. The oracle is the
// library's own plugin, still installed.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkWikiLink from "remark-wiki-link";
import { remarkCjkEmphasis } from "./cjkEmphasis.js";
import { remarkOndenWikiLink } from "./remarkWikiLinkLinear.js";
import { seedFrom } from "./test/helpers/propsConfig";

const base = () => unified().use(remarkParse).use(remarkCjkEmphasis).use(remarkGfm).use(remarkMath);
const original = base().use(remarkWikiLink, { aliasDivider: "|" }).freeze();
const linear = base().use(remarkOndenWikiLink).freeze();
let linksSeen = 0;

function same(markdown: string, label: string) {
  const expected = JSON.stringify(original.parse(markdown));
  linksSeen += expected.split('"type":"wikiLink"').length - 1;
  expect(JSON.stringify(linear.parse(markdown)), label).toBe(expected);
}

const here = fileURLToPath(new URL(".", import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});
const strings = (value: unknown): string[] => typeof value === "string" ? [value]
  : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

// Weighted towards what the rule reads: brackets, the divider, line ends and spaces.
const ATOMS = [
  "[", "[", "[[", "[[", "]", "]", "]]", "]]", "|", "|", "\n", " ", "a", "b", "[[a", "a]]", "[[a]]", "[[中|文]]", "![[", "\\", "\\[", "\\]", "\\|",
  "\t", "\r\n", "\n\n", "`", "```\n", "~~~\n", "$", "$$\n", "(", ")", "#", "^", "*", "_", "~~", "<", ">", "!", "&#91;",
  "中", "文", "，", "「", "| c | d |\n| - | - |\n", "| ", " |\n", "- ", "> ", "> [!note] ", "# ", "[^1]", "[^1]: ",
  "{a}", "](", "[t](u)", "<a>", "    ", "\0",
];
function random(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

describe("remarkOndenWikiLink reads the same links as remark-wiki-link", () => {
  // Synchronous comparisons: a limit cannot stop them, so it is only set far above what a busy machine needs.
  const LIMIT_MS = 600_000;

  it("on every fixture, the fuzz corpus and the repo's markdown", () => {
    const texts = [
      ...files(join(here, "fixtures")).concat(files(join(here, "test/fuzz-corpus"))),
      ...files(join(here, "../../../docs")).filter((path) => path.endsWith(".md")),
      join(here, "../../../AGENTS.md"), join(here, "../../../README.md"),
    ];
    expect(texts.length).toBeGreaterThan(50);
    for (const path of texts) {
      const content = readFileSync(path, "utf8");
      same(content, path);
      if (path.endsWith(".json")) for (const text of strings(JSON.parse(content))) same(text, `${path}: ${JSON.stringify(text)}`);
    }
  }, LIMIT_MS);

  it("on random bodies", () => {
    const seed = seedFrom("WIKILINK_SEED");
    const rand = random(seed);
    linksSeen = 0;
    for (let i = 0; i < 4000; i++) {
      // Most are short; every tenth is long, so one failed `[[` is followed by many that start inside what it read.
      const atoms = 1 + Math.floor(rand() * (i % 10 === 0 ? 300 : 40));
      let markdown = "";
      for (let n = 0; n < atoms; n++) markdown += ATOMS[Math.floor(rand() * ATOMS.length)];
      same(markdown, `#${i} (WIKILINK_SEED=${seed}) ${JSON.stringify(markdown)}`);
    }
    expect(linksSeen).toBeGreaterThan(1000);
  }, LIMIT_MS);
});
