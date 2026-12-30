// A note's footnotes, read as the reader draws them (the same GFM parse, so a `[^1]` in code or math, or one with no
// definition, is not a number): where each number is (readFootnotes), and how to draw one footnote alone
// (rehypeOnlyFootnote, for the hover preview).
import type { Element, ElementContent, Root as HastRoot } from "hast";
import type { FootnoteReference, Nodes } from "mdast";
import { visit, SKIP } from "unist-util-visit";
import { parserFor } from "./parsers.js";
import { stripFrontmatter } from "./frontmatter.js";

/** How two spellings of a label are the same footnote, and what a drawn number's address says of it. */
export function footnoteKey(label: string): string {
  let decoded = label;
  try { decoded = decodeURIComponent(label); } catch { /* a lone % is part of the label */ }
  return decoded.toUpperCase().toLowerCase();
}

/** The numbers drawn in the text, outside and inside footnotes, that lead to a footnote with something in it.
 *  Offsets are into the text given, frontmatter included. */
export function readFootnotes(markdown: string): ReadonlyArray<{ from: number; to: number; key: string }> {
  const source = stripFrontmatter(markdown);
  const shift = markdown.length - source.length;
  const filled = new Map<string, boolean>();
  const refs: { from: number; to: number; key: string }[] = [];
  const walk = (node: Nodes) => {
    if (node.type === "footnoteDefinition") {
      const key = footnoteKey(node.identifier);
      if (!filled.has(key)) filled.set(key, node.children.length > 0); // the renderer takes the first too
    } else if (node.type === "footnoteReference") {
      const { identifier, position } = node as FootnoteReference;
      refs.push({ from: position!.start.offset! + shift, to: position!.end.offset! + shift, key: footnoteKey(identifier) });
    }
    if ("children" in node) for (const child of node.children) walk(child);
  };
  walk(parserFor("drawnLinks").parse(source));
  return refs.filter((ref) => filled.get(ref.key));
}

/** The drawn note reduced to the blocks of footnote `key`, without the way back to the text. The whole note is read, so
 *  numbers, link definitions and quoted or indented footnotes are what they are in the note. */
export function rehypeOnlyFootnote(key: string) {
  return (tree: HastRoot) => {
    let found: Element | undefined;
    visit(tree, "element", (node) => {
      const id = node.tagName === "li" ? /^(?:user-content-)?fn-(.+)$/.exec(String(node.properties.id ?? ""))?.[1] : undefined;
      if (id !== undefined && !found && footnoteKey(id) === key) found = node;
    });
    if (found) {
      visit(found, "element", (node, index, parent) => {
        if (node.properties.dataFootnoteBackref === undefined || !parent || index === undefined) return;
        parent.children.splice(index, 1);
        return [SKIP, index];
      });
    }
    tree.children = (found?.children ?? []) as ElementContent[];
  };
}
