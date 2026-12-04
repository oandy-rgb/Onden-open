// What a note shows while its body holds two heads is a DERIVED projection (note_shown_bodies, migration 255; services/shownBody.ts; decision
// docs/decisions/sync-merge-is-join.md point 4): every node works it out from the heads, so it must never travel and never become a write.
//   1. one writer: only services/shownBody.ts inserts, updates or deletes its rows (the foreign key on the heads removes a row with them, not code);
//   2. the sending side never reads it: no file of spine/ (the merge core, the bundle and snapshot readers and writers) and none of the services that read a
//      change bundle or a snapshot names the table or imports the module that reads it;
//   3. who reads the table by name: a short list, each with its reason. Every other reader of a note's text goes through shownMarkdownSql / shownBodiesOf;
//   4. who reads the stored body (content_nodes.markdown) itself: a list, each with the reason it wants the unit and not what the note shows;
//   5. negative controls: each rule fails the spelling it is for.
// The behaviour behind 2 (a bundle and a snapshot read the same pages whatever the projection holds) is test/bodyShownView.integration.test.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}
const rel = (f: string) => relative(SRC, f).split("\\").join("/");
const files = sourceFiles(SRC).map((f) => ({ path: rel(f), text: readFileSync(f, "utf8") }));

const TABLE = /\bnote_shown_bodies\b/;
const WRITES = /(?:insertInto|updateTable|deleteFrom|mergeInto)\(\s*["'`]note_shown_bodies\b|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+note_shown_bodies\b/i;
const IMPORTS_IT = /from\s+["'][^"']*\/shownBody(?:Sql)?\.js["']/;

// ratchet:list SHOWN_BODY_TABLE_READERS
const MAY_NAME_THE_TABLE: Record<string, string> = {
  "services/shownBody.ts": "the one writer, and shownBodiesOf",
  "services/shownBodySql.ts": "shownMarkdownSql: the one column expression every reader that selects notes uses",
  "services/textSearch.ts": "search: the stored body and the projection tested apart, so the stored body keeps its text index (shownTextMatchSql)",
  "services/maintenance/prune.ts": "a blob a note shows now is kept: the next write over it names it as its base",
  "dbSchema.generated.ts": "the generated types of every table",
};
/** The files that read or write what travels: a change bundle (services/stampedBundle.ts) and a snapshot (services/stampedSnapshot*.ts), all of spine/, and
 *  the distributed sync bridge (distributedSync/: it reads the unit and sends state on). */
const SENDING = (path: string) => path.startsWith("spine/") || path.startsWith("distributedSync/") || /^services\/stamped(Bundle|Snapshot)/.test(path);

describe("what a note shows is derived: one writer, never sent", () => {
  it("only services/shownBody.ts writes the projection", () => {
    expect(files.filter((f) => WRITES.test(f.text)).map((f) => f.path)).toEqual(["services/shownBody.ts"]);
  });

  it("nothing that reads or writes a change bundle or a snapshot names the projection or imports its reader", () => {
    expect(files.filter((f) => SENDING(f.path) && (TABLE.test(f.text) || IMPORTS_IT.test(f.text))).map((f) => f.path)).toEqual([]);
  });

  it("the table is read by name only where listed", () => {
    expect(files.filter((f) => TABLE.test(f.text)).map((f) => f.path).sort()).toEqual(Object.keys(MAY_NAME_THE_TABLE).sort());
  });
});

// ── 4. who reads the stored body ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// content_nodes.markdown is the body unit's winning head: what syncs. What a person sees, searches, links, exports or hands to an AI is the text the note SHOWS
// (shownMarkdownSql / shownBodiesOf / shownBlocksOf), which is that head unless the body holds two. A file that reads the column itself must be listed here with
// the reason it wants the unit: replicated state, history, a write that measures anchors on the stored body, a write merged onto the shown text by updateNode.
// The test reads SQL texts and kysely selects, so it is a net with holes (a column read through `SELECT *` or a helper is not seen): it catches the usual
// spellings, `alias.markdown` and `SELECT … markdown … FROM content_nodes` in a template, `"markdown"` / `"n.markdown"` in a `.select(…)`.

/** The SQL texts of a file: its template literals with every `${…}` cut out (an interpolated constant is the projection or a helper, never the column). */
const sqlTexts = (text: string): string[] =>
  [...text.matchAll(/`[^`]*`/gs)].map((m) => m[0].replace(/\$\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, " "));
/** Where `text` reads the stored body itself: an empty list when it reads none (or names no note table at all). */
function storedBodyReads(text: string): string[] {
  if (!/content_nodes|notesWithIds/.test(text)) return [];
  const hits: string[] = [];
  for (const sqlText of sqlTexts(text)) {
    for (const m of sqlText.matchAll(/(?<![\w$./@])(?!sb\.)[a-z_]{1,14}\.markdown\b/g)) hits.push(m[0]);
    if (/content_nodes/.test(sqlText)) {
      hits.push(...(sqlText.match(/\bSELECT\b(?:(?!\bFROM\b)[\s\S])*?(?<![\w.$/@])(?<!AS\s)markdown\b(?![\w(])/g) ?? []).map(() => "SELECT … markdown"));
      hits.push(...(sqlText.match(/\bRETURNING\b[^;]*?(?<![\w.])markdown\b/g) ?? []).map(() => "RETURNING … markdown"));
    }
  }
  for (const m of text.matchAll(/\.select\(\s*\[[^\]]*\]/gs)) for (const k of m[0].matchAll(/(?<!as\()["'](?:[a-z]{1,3}\.)?markdown["']/g)) hits.push(`.select(${k[0]})`);
  hits.push(...(text.match(/\.select\(\s*["'](?:[a-z]{1,3}\.)?markdown["']/g) ?? []).map(() => ".select(markdown)"));
  return hits;
}

// ratchet:list STORED_BODY_READERS
const READS_THE_UNIT: Record<string, string> = {
  "services/shownBody.ts": "the owner: works the view out of the unit, and answers the stored body where the note holds one head",
  "spine/stampedMerge/dbRows.ts": "the merge core: replicated state",
  "distributedSync/bridge/capture.ts": "the distributed-sync bridge: replicated state",
  "distributedSync/bridge/genesis.ts": "the distributed-sync bridge: replicated state",
  "distributedSync/bridge/project.ts": "the distributed-sync bridge: replicated state",
  "distributedSync/bridge/view.ts": "the distributed-sync bridge: replicated state",
  "services/receivedDerivation.ts": "the stored bodies a change bundle wrote and replaced, kept as blobs (a later merge's base)",
  "services/eventRestore/restore.ts": "a restore is a write over the stored body (history is about writes)",
  "services/history/activity.ts": "history: what each write stored",
  "services/history/pointInTime.ts": "history: what each write stored",
  "services/history/rewind.ts": "history: what each write stored",
  "services/backupRestore.ts": "restoring a backup writes stored bodies and the anchors measured on them",
  "services/exportZip.ts": "reads the shown text for an export and a backup alike; the rule's hits here are code between the backticks of its comments (n.markdown is the shown text it selected)",
  "services/purgedContent.ts": "a permanent delete erases what the stored body and the shown text name: both are read",
  "services/blockAnchors/blockNodeLink.ts": "anchors are measured on the stored body",
  "services/blockAnchors/recover.ts": "anchors are measured on the stored body",
  "services/blockAnchors/store.ts": "anchors are measured on the stored body",
  "services/blockIdMigration.ts": "rewrites `^id`s at anchors measured on the stored body",
  "services/blockMarkerRepair.ts": "repairs `^id` markers at anchors measured on the stored body",
  "services/blockLinks.ts": "a linked part's new anchor is measured on the stored body",
  "services/agentSessions.ts": "a mention's new anchor is measured on the stored body (anchorForMention); the mention itself is read on the shown text",
  "services/exportPartLinks.ts": "a part link's words are cut at its anchor, measured on the stored body",
  "services/blockLinkRewrite.ts": "rewrites block links in the stored body; updateNode merges the save onto the shown text (its base is the stored body)",
  "services/canvasNodes.ts": "the value a canvas write replaces (its event's before)",
  "services/nodeReads.ts": "a system job's read of the body it replaces (noteTextForJob, the PDF page conversion); a body that holds two heads refuses the job's write (unit_in_conflict)",
  "services/dispatcherQueue.ts": "a body-derived attribute is a write: worked out from the unit, never from the view",
  "services/nodeUpdate.ts": "the save itself: what it replaces is the stored row, compared against the shown text (shownBodiesOf)",
  "modules/importers/notion/database.ts": "an import's own note, written again; updateNode merges onto the shown text",
  "modules/importers/shared/identity.ts": "a re-import compares what it stored the last time",
  "modules/tasks/focus.ts": "a task's own body (a task note), written next",
  "services/standaloneTasks.ts": "a task's own body (a task note)",
  "services/tasksStore.ts": "a task's own body (a task note)",
  "services/blockNodes.ts": "whether a tag's own row has no text (an auto-made tag)",
};

describe("the stored body is read only where listed; every other reader reads what the note shows", () => {
  it("each file that reads content_nodes.markdown itself is listed, with its reason", () => {
    const readers = files.filter((f) => storedBodyReads(f.text).length > 0).map((f) => f.path).sort();
    expect(readers.filter((p) => !(p in READS_THE_UNIT))).toEqual([]);
  });
  it("the list holds no file that no longer reads it", () => {
    const readers = new Set(files.filter((f) => storedBodyReads(f.text).length > 0).map((f) => f.path));
    expect(Object.keys(READS_THE_UNIT).filter((p) => !readers.has(p))).toEqual([]);
  });
});

describe("the guards above catch what they are for (negative controls)", () => {
  it("the reader rule sees each spelling of a raw read, and none of the projection's", () => {
    const sql = (s: string) => `const r = await q(\`${s}\`);`;
    expect(storedBodyReads(sql("SELECT n.id, n.markdown FROM content_nodes n"))).toEqual(["n.markdown"]);
    expect(storedBodyReads(sql("SELECT id, markdown FROM content_nodes WHERE id = $1"))).toEqual(["SELECT … markdown"]);
    expect(storedBodyReads(`db.selectFrom("content_nodes").select(["id", "markdown"])`)).toEqual([`.select("markdown")`]);
    expect(storedBodyReads(`db.selectFrom("content_nodes").select("markdown")`)).toEqual([".select(markdown)"]);
    expect(storedBodyReads(sql("SELECT id, ${SHOWN_MARKDOWN_OF_N} AS markdown FROM content_nodes n"))).toEqual([]);
    expect(storedBodyReads(`db.selectFrom("content_nodes").select(["id", sql\`x\`.as("markdown")])`)).toEqual([]);
  });
  it("the sending-side rule fails a spine file that names the table or imports its reader", () => {
    const fake = [{ path: "spine/fake.ts", text: "SELECT markdown FROM note_shown_bodies" }, { path: "spine/fake2.ts", text: `import { x } from "../services/shownBody.js";` }];
    expect(fake.filter((f) => SENDING(f.path) && (TABLE.test(f.text) || IMPORTS_IT.test(f.text))).map((f) => f.path)).toEqual(["spine/fake.ts", "spine/fake2.ts"]);
    expect(WRITES.test(`await db.insertInto("note_shown_bodies").values(v)`)).toBe(true);
    expect(WRITES.test("DELETE FROM note_shown_bodies WHERE true")).toBe(true);
  });
});
