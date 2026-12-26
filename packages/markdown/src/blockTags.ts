// `@onden/markdown/block-tags`: rewriting the tag names written in a body's `{…}` (a tag merged or renamed).

import { blockTagSlotsIn } from "./blocks.js";
import { isTagPath } from "./text.js";

/** `markdown` with the tag names in every block's `{…}` passed through `rename` (the name or path as written, and where its braces
 *  start in `markdown`; null keeps it). A new name `{…}` cannot hold keeps the old one (it would turn the braces into plain text). A renamed entry that
 *  comes out as a name already there is left out; an entry not renamed always stays. Braces that are only text (code, escaped) stay. */
export function renameBlockTags(markdown: string, rename: (written: string, bracesAt: number) => string | null): string {
  let out = markdown;
  // Back to front, so the offsets of the blocks still to do stay true.
  const braces = blockTagSlotsIn(markdown, 0, markdown.length).flatMap((s) => (s.braces ? [s.braces] : [])).sort((a, b) => b.from - a.from);
  for (const { from, to } of braces) {
    const entries = out.slice(from + 1, to - 1).split(",").map((e) => e.trim()).filter(Boolean).map((entry) => {
      // `key: value` entries are block attributes, not tags.
      const next = entry.includes(":") ? null : rename(entry, from);
      return next !== null && next !== entry && isTagPath(next) ? { name: next, renamed: true } : { name: entry, renamed: false };
    });
    const changed = entries.some((e) => e.renamed);
    // Exact names: two that differ only in case can be two tags.
    const taken = new Set(entries.filter((e) => !e.renamed).map((e) => e.name));
    const kept = entries.flatMap(({ name, renamed }) => {
      if (!renamed) return [name];
      if (taken.has(name)) return [];
      taken.add(name);
      return [name];
    });
    if (changed) out = `${out.slice(0, from + 1)}${kept.join(", ")}${out.slice(to - 1)}`;
  }
  return out;
}
