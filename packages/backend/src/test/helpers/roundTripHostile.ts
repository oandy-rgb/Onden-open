// Awkward notes for the two-round trips (properties/*RoundTrip*): the worlds of
// roundTripArb.ts with file names a disk or a link dislikes, and with blocks
// people really write that the plain generator has none of: nested quotes,
// tables, frontmatter-like text, formulas and embeds inside other blocks,
// paragraph tags, task lines, handwriting and property values YAML could read
// as something else.

import fc from "fast-check";
import { INCLUDE_KNOWN } from "./propsConfig.js";
import { uniqueTitles, word, worldSpec, type AttrSpec, type BlockSpec, type WorldOptions, type WorldSpec } from "./roundTripArb.js";
import { linkable } from "./roundTripRender.js";
import { vaultName } from "../../services/vaultPath.js";
import { inkValue } from "./roundTripRichSpec.js";

/** File names a disk, a zip or a `[[link]]` has trouble with. */
const HOSTILE_TITLES = [
  "CON", "nul.txt", "a.", ".hidden", "..", "README", "index", "筆記.md", "tag-筆記", "未命名", "任務",
  "a  b", "100%", "%20", "a+b", "x#y", "a|b", "[草稿]", "a\\b", "為什麼?", 'say "hi"', "1/2", "a:b", "全形：冒號",
  "- dash", "> quote", "2026-01-02", "true", "null", "é NFD", "長".repeat(90), "😀",
];

/** Property values a YAML reader could take for something other than this text. */
const HOSTILE_VALUES = ["true", "null", "~", "123", "007", "1e3", "2026-02-30", "[a, b]", "{x: 1}", "- x", "# c", "'quoted'", "a: b", "&anchor", "*ref", "!tag", "|", ">", "---", "[[未建立]]"];

/** Blocks of Markdown; `T` is the title of another note that a link can carry. */
const TEMPLATES: ReadonlyArray<(t: string, w: string) => string> = [
  (t, w) => `> ${w}\n> > 第二層 [[${t}]]\n> > > 第三層 ${w}`,
  (t, w) => `> - ${w}\n> - [[${t}|${w}]]\n>\n> \`\`\`ts\n> const x = "[[not a link]]";\n> \`\`\``,
  (t, w) => `| ${w} | 公式 |\n| --- | :---: |\n| [[${t}\\|${w}]] | $a_{1}+b$ |\n| a \\| b | **${w}** |`,
  (_t, w) => `> $$\n> \\sum_{i=1}^{n} i\n> $$\n> ${w}`,
  (t, w) => `> [!note] ${w}\n> ![[${t}]]`,
  (_t, w) => `---\n\ntitle: ${w}\ntags: [假的]\n\n---`,
  (_t, w) => `\`\`\`yaml\n---\ntitle: ${w}\n---\n\`\`\``,
  (_t, w) => `${w} {idea}`,
  (_t, w) => `- [ ] ${w} {task}\n  - [x] 子項 ${w}`,
  (_t, w) => `1. ${w}\n   > ${w}\n   - [ ] ${w}`,
  (_t, w) => `${w}<br>${w} <!-- 註解 ${w} -->`,
  (_t, w) => `${w}[^1]\n\n[^1]: ${w}`,
];

const rawBlock = fc.record({ template: fc.nat({ max: TEMPLATES.length - 1 }), target: fc.nat({ max: 99 }), text: word });

/** Whether the export may name `title`'s file otherwise than the title, by the product's own rule (services/vaultPath.ts
 *  vaultName: unsafe characters, a leading dot, a cut, a Windows reserved name), or with a ` 2` because another of `titles`
 *  gets the same name (vaultPaths, ignoring case). Either is a link the export rewrites to name the file. */
function fileRenamed(title: string, titles: readonly string[]): boolean {
  const name = vaultName({ id: "x", title, slug: null });
  if (name !== title) return true;
  return titles.some((other) => other !== title && vaultName({ id: "x", title: other, slug: null }).toLowerCase() === name.toLowerCase());
}

/** The block `b` draws, linking to one of `targets` (`titles`: every title of the world, for the names the files clash on).
 *  A table that links to a title whose file is named otherwise comes back with one cell more: issue #3682, pinned in
 *  exportImportRoundTrip.property.test.ts. PROPS_INCLUDE_KNOWN=1 lets it. */
function drawn(b: { template: number; target: number; text: string }, targets: readonly string[], titles: readonly string[] = targets): string {
  const template = TEMPLATES[b.template]!;
  const target = targets[b.target % targets.length] ?? "未建立";
  const block = template(target, b.text);
  return !INCLUDE_KNOWN && block.startsWith("|") && fileRenamed(target, titles) ? template("未建立", b.text) : block;
}

/** One to three of those blocks as text, linking to one of `titles`: for a file a generator wrote whole (a Notion page). */
export const awkwardMarkdown = (titles: readonly string[]): fc.Arbitrary<string> => {
  const targets = titles.filter(linkable);
  return fc.array(rawBlock, { minLength: 1, maxLength: 3 }).map((blocks) => blocks.map((b) => drawn(b, targets)).join("\n\n"));
};

/** A title a disk, a zip or a link has trouble with. */
export const awkwardTitle = fc.constantFrom(...HOSTILE_TITLES);

/** A property value YAML could read as something else. */
export const awkwardValue = fc.constantFrom(...HOSTILE_VALUES);

export type HostileOptions = Pick<WorldOptions, "maxNotes" | "trashed" | "media" | "canvas" | "standaloneTasks" | "tagFunctions"> & {
  /** Give some notes a handwriting tab (`note_ink`). */
  ink?: boolean;
};

export function hostileWorld(options: HostileOptions = {}): fc.Arbitrary<WorldSpec> {
  return worldSpec(options).chain((spec) => fc.record({
    notes: fc.array(fc.record({
      title: fc.option(awkwardTitle, { freq: 2, nil: null }),
      blocks: fc.array(rawBlock, { minLength: 1, maxLength: 3 }),
      value: fc.option(awkwardValue, { freq: 2, nil: null }),
      ink: fc.boolean(),
    }), { minLength: spec.notes.length, maxLength: spec.notes.length }),
  }).map(({ notes: extra }): WorldSpec => {
    const titles = uniqueTitles(spec.notes.map((n, i) => extra[i]!.title ?? n.title));
    const notes = spec.notes.map((note, i) => {
      // A link names a live note: the trip does not carry the trash.
      const targets = titles.filter((t, j) => j !== i && !spec.notes[j]!.trashed && linkable(t));
      const raw = extra[i]!.blocks.map((b): BlockSpec => ({ kind: "raw", markdown: drawn(b, targets, titles) }));
      const value = extra[i]!.value;
      const attrs: AttrSpec[] = [
        ...note.attrs,
        ...(value === null ? [] : [{ key: "hostile", value, valueType: "text" as const }]),
        ...(options.ink && extra[i]!.ink ? [{ key: "note_ink", value: inkValue({ key: "note_ink", strokes: 2, shapes: 1, salt: i }), valueType: "text" as const }] : []),
      ];
      // A `---` block at the very start of a body is read as frontmatter, and the export drops its `title:`, `tags:` and empty
      // lines: issue #3579, pinned in exportImportRoundTrip.property.test.ts. PROPS_INCLUDE_KNOWN=1 lets it lead.
      const blocks: BlockSpec[] = [...note.blocks, ...raw];
      if (!INCLUDE_KNOWN && blocks[0]?.kind === "raw" && blocks[0].markdown.startsWith("---")) blocks.unshift({ kind: "paragraph", text: "開頭", ref: null });
      return { ...note, title: titles[i]!, blocks, attrs };
    });
    return { ...spec, notes };
  }));
}
