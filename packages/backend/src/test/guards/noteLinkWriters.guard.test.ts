// A note's `[[links]]` are derived in the same transaction as whatever writes its row or its text (services/wikilinkEdges.ts): an import, a restore or
// a node made without text that skipped the derivation left notes whose links showed in the text but had no edge, so no backlink and no edge of the
// published site's graph followed them. Every file that inserts a content_nodes row or writes its `markdown` must call one of the derivation's entries;
// a new writer fails here until it does (or is listed with the reason it may not). What a writer still forgets (a column list built at run time is not
// seen here) the start-up pass catches: migration 146's triggers mark the note stale and deriveStaleNoteLinks derives it at the next start.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dirname, "..", "..");
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}
const files = sourceFiles(SRC).map((path) => ({ file: relative(SRC, path).split("\\").join("/"), text: readFileSync(path, "utf8") }));

/** A statement that makes a note or writes its text: an INSERT into content_nodes (raw or kysely), an UPDATE of content_nodes that sets `markdown`
 *  (raw or kysely), or the save's column list naming it (nodeUpdate.ts NODE_COLUMNS). */
const WRITES_NOTE = /INSERT INTO content_nodes\b|insertInto\("content_nodes"\)|UPDATE content_nodes\b[^;`]*\bSET\b[^;`]*\bmarkdown\s*=|updateTable\("content_nodes"\)[^;]*\.set\(\{[^}]*\bmarkdown\b|NODE_COLUMNS = \[[^\]]*"markdown"/is;
/** The derivation's entries: a new note's (finishNewNote, deriveNewNodeLinks), a body change's (applyBodyChange), a body taken by bundle
 *  (deriveFromBody), and the rule itself from either side (syncWikilinkEdges, relinkTarget). */
const DERIVES = /\b(?:finishNewNote|deriveNewNodeLinks|applyBodyChange|deriveFromBody|syncWikilinkEdges|relinkTarget)\b/;

// ratchet:list NOTE_LINK_WRITERS
/** Files that make a note or write its text, each with how its links follow (checked below: it names an entry). */
const WRITERS: Record<string, string> = {
  "services/noteCreate.ts": "every new note: finishNewNote",
  "services/noteDuplicate.ts": "a copy: finishNewNote",
  "services/templateExpander.ts": "a template's child notes: finishNewNote",
  "services/tasksStore.ts": "a task: finishNewNote with its text, deriveNewNodeLinks without",
  "services/tagWrites.ts": "a tag (named by [[its title]] from any space): deriveNewNodeLinks",
  "services/siteConfig.ts": "the site's config note: deriveNewNodeLinks",
  "services/nodeUpdate.ts": "a save (the one row write, NODE_COLUMNS): applyBodyChange",
  "modules/importers/notion/database.ts": "a Notion row's page: applyBodyChange",
};

describe("every write of a note's row or text derives its [[links]]", () => {
  it("only the listed files make a note or write its text", () => {
    const writers = files.filter((f) => WRITES_NOTE.test(f.text)).map((f) => f.file).sort();
    expect(writers, "a new writer of content_nodes or its text: derive its links in the same transaction (services/newNoteDerived.ts finishNewNote, services/bodySideEffects.ts applyBodyChange, or wikilinkEdges.ts deriveNewNodeLinks), then list it here with how").toEqual(Object.keys(WRITERS).sort());
  });

  it("each of them calls the derivation", () => {
    for (const file of Object.keys(WRITERS)) {
      expect(DERIVES.test(files.find((f) => f.file === file)!.text), `${file} writes a note without deriving its [[links]]`).toBe(true);
    }
  });

  it("the patterns catch the writes they are meant to, and not reads", () => {
    expect(WRITES_NOTE.test("INSERT INTO content_nodes (id, title, markdown) VALUES ($1, $2, $3)")).toBe(true);
    expect(WRITES_NOTE.test("UPDATE content_nodes SET markdown = $3, updated_at = now() WHERE id = $1")).toBe(true);
    expect(WRITES_NOTE.test('db.insertInto("content_nodes").values({ id })')).toBe(true);
    expect(WRITES_NOTE.test('db.updateTable("content_nodes").set({ markdown: body }).where("id", "=", id)')).toBe(true);
    expect(WRITES_NOTE.test("SELECT markdown FROM content_nodes WHERE id = $1")).toBe(false);
    expect(WRITES_NOTE.test("UPDATE content_nodes SET title = $2 WHERE id = $1")).toBe(false);
    expect(WRITES_NOTE.test('db.updateTable("content_nodes").set({ slug: s })')).toBe(false);
    expect(DERIVES.test("await finishNewNote(row, { eventId, actor })")).toBe(true);
    expect(DERIVES.test("await enqueueBackup({ workspaceId, nodeId, markdown })")).toBe(false);
  });
});
