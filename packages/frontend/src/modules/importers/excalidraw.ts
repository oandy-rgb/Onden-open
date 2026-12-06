// Obsidian Excalidraw drawings (obsidian-excalidraw-plugin `*.excalidraw.md`)
// → a handwriting page (InkDocument). One decoder: folder import calls it, and
// the page it returns is stored through the one ink_data codec (store.ts
// encodeInk). Nothing is dropped without a reason in `skipped`. The drawing is
// converted at import only: the original file and the plugin's frontmatter
// (its `excalidraw-*` keys and `excalidraw` tag) are not kept (user, 2026-10-18,
// 「Excalidraw標籤刪了 只在匯入時轉換」).
//
// The file is Markdown: frontmatter with `excalidraw-plugin`, the note's own
// text, then `# Excalidraw Data` with the text elements and the drawing in a
// ```compressed-json block (LZString.compressToBase64, wrapped with blank
// lines) or, in older/decompressed files, a plain ```json block.

import { decompressFromBase64 } from "lz-string";
import type { InkDocument } from "../../lib/ink";
import { readFrontmatter, writeFrontmatter, type FrontmatterEntry } from "@onden/markdown";
import { PAGE_WIDTH, elementsToInk, type ExcalidrawElement, type ExcalidrawFiles, type ExcalidrawSkip, type PlacedImage, type PlacedTextBox } from "./excalidrawElements";

export type { ExcalidrawSkip };
export type ExcalidrawImport = {
  /** The note's title: the file name without `.excalidraw.md`. */
  title: string;
  /** The note's own text (its frontmatter and what it says above the drawing data). The drawing's text is on the page. */
  body: string;
  doc: InkDocument;
  /** The drawing's text, as page text boxes (`page_text`). */
  boxes: PlacedTextBox[];
  /** The drawing's pictures, with their files (`page_images`; drawingImport.ts stores the files). */
  images: PlacedImage[];
  skipped: ExcalidrawSkip[];
};

/** Is this file an Excalidraw drawing note? By name, or by the plugin's frontmatter key. */
export function isExcalidrawFile(path: string, content: string): boolean {
  if (/\.excalidraw\.md$/i.test(path)) return true;
  return /\.md$/i.test(path) && (readFrontmatter(content)?.entries.some((entry: FrontmatterEntry) => entry.key === "excalidraw-plugin") ?? false);
}

/** The drawing's JSON text, or null when the file has none it can read. */
function drawingJson(content: string): { json: string } | null {
  const compressed = /```compressed-json\r?\n([\s\S]*?)```/.exec(content);
  if (compressed) {
    const json = decompressFromBase64(compressed[1].replace(/\s+/g, ""));
    return json ? { json } : null;
  }
  const plain = /```json\r?\n([\s\S]*?)```/.exec(content);
  return plain ? { json: plain[1] } : null;
}

/** The note's own text: its frontmatter without the plugin's own entries
 *  (withoutPluginFrontmatter) and the body above `# Excalidraw Data`, minus the
 *  plugin's "switch to Excalidraw view" banner. */
function noteBody(content: string, alias: string): string {
  // The block as written (Obsidian puts blank lines inside it): readFrontmatter keeps them as entries.
  const parsed = readFrontmatter(content);
  const fmLength = parsed ? content.length - parsed.body.length : 0;
  const inner = parsed ? parsed.entries.flatMap((e) => e.lines).join("\n") : "";
  // Obsidian links the drawing as [[name.excalidraw]]; the title drops
  // ".excalidraw", so the old name stays an alias (added to the note's own aliases).
  const front = writeFrontmatter([{ key: null, lines: withAlias(withoutPluginFrontmatter(inner.replace(/\s+$/, "")), alias).split("\n") }]);
  let text = content.slice(fmLength);
  const data = text.search(/^#+\s*Excalidraw Data\s*$/m);
  if (data >= 0) text = text.slice(0, data);
  text = text.split(/\r?\n/).filter((line) => !/Switch to EXCALIDRAW VIEW/i.test(line)).join("\n").trim();
  return front + (text ? `${text}\n` : "");
}

const isPluginTag = (item: string) => item.trim().replace(/^["'#]+|["']$/g, "").toLowerCase() === "excalidraw";

/** The frontmatter without what the Excalidraw plugin writes for itself: its
 *  `excalidraw-*` keys (with any indented continuation lines) and the
 *  `excalidraw` tag, in whichever YAML form `tags` uses. The person's own keys
 *  and tags stay. */
export function withoutPluginFrontmatter(front: string): string {
  const lines = front ? front.split(/\r?\n/) : [];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^excalidraw-[\w-]*\s*:/i.test(line)) {
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) i++;
      continue;
    }
    const tags = /^tags\s*:\s*(.*)$/.exec(line);
    if (!tags) { out.push(line); continue; }
    const value = tags[1]!.trim();
    if (value.startsWith("[")) {
      const kept = value.replace(/^\[|\]$/g, "").split(",").map((item) => item.trim()).filter((item) => item && !isPluginTag(item));
      if (kept.length) out.push(`tags: [${kept.join(", ")}]`);
    } else if (value) {
      if (!isPluginTag(value)) out.push(line);
    } else {
      // Block list: the indented "- item" lines that follow.
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s+-\s/.test(lines[i + 1]!)) items.push(lines[++i]!);
      const kept = items.filter((item) => !isPluginTag(item.replace(/^\s+-\s*/, "")));
      if (kept.length) out.push("tags:", ...kept);
    }
  }
  return out.join("\n");
}

/** Frontmatter with `alias` among its aliases, in whichever YAML form the
 *  note uses — inline list, single value or block list — or a new line. */
function withAlias(front: string, alias: string): string {
  const quoted = JSON.stringify(alias);
  const lines = front ? front.split(/\r?\n/) : [];
  const at = lines.findIndex((line) => /^aliases\s*:/.test(line));
  if (at < 0) return [...lines, `aliases: [${quoted}]`].join("\n");
  const value = lines[at].replace(/^aliases\s*:\s*/, "");
  const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, "");
  if (value.startsWith("[")) {
    const items = value.replace(/^\[|\]\s*$/g, "").split(",").map(unquote).filter(Boolean);
    if (!items.includes(alias)) lines[at] = value.replace(/\]\s*$/, `${items.length ? ", " : ""}${quoted}]`).replace(/^/, "aliases: ");
  } else if (value.trim()) {
    if (unquote(value) !== alias) lines[at] = `aliases: [${value.trim()}, ${quoted}]`;
  } else {
    // Block list: the indented "- item" lines that follow.
    let end = at + 1;
    while (end < lines.length && /^\s+-\s/.test(lines[end])) end++;
    const items = lines.slice(at + 1, end).map((line) => unquote(line.replace(/^\s+-\s*/, "")));
    if (!items.includes(alias)) lines.splice(end, 0, `  - ${quoted}`);
  }
  return lines.join("\n");
}

/** The drawing as a handwriting page, or null when it can't be read — no
 *  drawing block, bad compression or JSON, or a scene that parses but is
 *  malformed (the import then lists the file instead of failing the upload). */
export function decodeExcalidraw(path: string, content: string): ExcalidrawImport | null {
  try { return decode(path, content); } catch { return null; }
}

function decode(path: string, content: string): ExcalidrawImport | null {
  const found = drawingJson(content);
  if (!found) return null;
  let scene: { elements?: unknown; files?: ExcalidrawFiles };
  try { scene = JSON.parse(found.json); } catch { return null; }
  if (!scene || typeof scene !== "object" || !Array.isArray(scene.elements)) return null;
  const files = scene.files && typeof scene.files === "object" ? scene.files : {};
  const page = elementsToInk(scene.elements as ExcalidrawElement[], files);

  const fileName = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  return {
    title: fileName.replace(/\.excalidraw$/i, ""),
    body: noteBody(content, fileName),
    doc: { version: 1, strokes: page.strokes, erased: {}, page: { width: PAGE_WIDTH }, ...(page.shapes.length ? { shapes: page.shapes } : {}) },
    boxes: page.boxes,
    images: page.images,
    skipped: page.skipped,
  };
}
