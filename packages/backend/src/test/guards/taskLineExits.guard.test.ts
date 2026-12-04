// A task line's box shows its task's status wherever the server hands a note's text to a person or to the AI
// (services/taskLineDisplay.ts taskLinesShown; docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲). The app draws
// its own copy the same way (frontend lib/taskLineBoxes.ts: the editor, the preview, a board card).
//
// Where text leaves for a reader: the AI's tools and runs (services/agentTools, services/harness, services/agentRuntime, every file
// that defines an AgentTool), the exports (services/export*.ts), the published site (modules/website/publishing), the slides tools,
// and the AI panel / selection entries. A file there that reads a note's text (a SELECT of `markdown` from content_nodes, readableNote, or
// shownBodiesOf / shownBlocksOf / shownNoteBlocks) must call taskLinesShown, or be listed below with the reason the box it reads never reaches a reader.
// What it hands taskLinesShown is the text the note SHOWS (shownMarkdownSql / shownBodiesOf, services/shownBody.ts), not the stored body: that half is
// guards/shownBodyNeverTravels (READS_THE_UNIT); the behaviour of both together, on a line only a losing head has, is shownTaskLines.integration.test.ts.
//
// Not covered: a new exit outside those places (add its folder to OUTWARD), and a file that hands text read by a helper elsewhere.
// The app's own reads (GET /api/nodes, the sync) carry the stored text on purpose: it is the base the editor saves from, and every
// app surface draws it through lib/taskLineBoxes.ts.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(import.meta.dirname, "..", "..");

const OUTWARD = [
  /^services\/agentTools\//, /^services\/harness\//, /^services\/agentRuntime\//, /^modules\/website\/publishing\//, /^modules\/slides\//,
  /^services\/export[A-Z]\w*\.ts$/, /^services\/(panelChat|aiSessionStart|selectionDelivery)\.ts$/,
];

// Files that read a note's stored text and do not show it through taskLinesShown, each with the reason no box of it reaches a reader.
// Only shrinks (scripts/ratchetLib.mjs); a file that stops matching must be removed (checked below).
// ratchet:list taskLineRawReads
const RAW_READS: Record<string, string> = {
  "modules/website/publishing/excerptEmbeds.ts": "quotes an excerpt block (a quote and its source line, @onden/markdown excerpt.ts), not a task line",
  "modules/website/publishing/publishedSet.ts": "only asks whether a note's text is blank",
  "modules/website/publishing/queryBlocks.ts": "evaluates a query over notes; what it lists is titles and fields, not the text",
  "services/agentTools/getAttachment.ts": "only checks that the text names the media asked for; no text is returned",
  "services/agentTools/readableNote.ts": "the lookup getNode and getSlides share; each shows the text through taskLinesShown",
  "services/aiSessionStart.ts": "the selection is found in the stored text to be replaced there (a write's base), not shown",
  "services/exportPartLinks.ts": "a part link quotes the paragraph's words (partPlainText drops the list marker and the box)",
  "services/harness/noteSkills.ts": "not yet shown through taskLinesShown: a skill note's body is the person's instructions to the AI",
  "services/panelChat.ts": "the bodies it reads are filled into a map that nothing reads; no text leaves",
  "services/selectionDelivery.ts": "the answer replaces the selection in the stored text (a write's base), not shown",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "node_modules" ? [] : sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

/** Code without comments and without the package name `@onden/markdown` (it is not the column). */
const code = (text: string) => text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n").replace(/@onden\/markdown[\w/-]*/g, "");
/** Reads a note's text: a SQL SELECT of `markdown` from content_nodes, a Kysely select of it, readableNote, or one of the shown-text answers
 *  (services/shownBody.ts shownBodiesOf / shownBlocksOf / shownNoteBlocks: that text is what shownBodyNeverTravels wants read, so only this guard sees it). */
const readsText = (t: string) =>
  /\bmarkdown\b[^`;]{0,1200}?\bFROM\s+content_nodes\b/i.test(t)
  || /selectFrom\(\s*"content_nodes[^)]*\)[^;]{0,300}?"(\w+\.)?markdown\b/.test(t)
  || /\b(readableNote|shownBodiesOf|shownBlocksOf|shownNoteBlocks)\(/.test(t);

const files = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path).split(sep).join("/"), text: code(readFileSync(path, "utf8")) }));
const outward = files.filter((f) => OUTWARD.some((r) => r.test(f.rel)) || /\bAgentTool</.test(f.text));
const reading = outward.filter((f) => readsText(f.text));
const shows = (f: { text: string }) => /\btaskLinesShown\(/.test(f.text);

describe("every exit of a note's text shows a task line's box as its task's", () => {
  it("finds the exits it guards (the scan still matches)", () => {
    for (const rel of ["services/agentTools/getNode.ts", "services/harness/scope.ts", "modules/slides/deckTools.ts", "services/exportZip.ts", "modules/website/publishing/snapshot.ts"]) {
      expect(reading.some((f) => f.rel === rel && shows(f)), rel).toBe(true);
    }
  });

  it("each file there that reads the stored text calls taskLinesShown or is listed with a reason", () => {
    const loose = reading.filter((f) => !shows(f) && !(f.rel in RAW_READS)).map((f) => f.rel);
    expect(loose, `${loose.join(", ")}: show the text through taskLinesShown (services/taskLineDisplay.ts), or add it to RAW_READS with the reason no box reaches a reader`).toEqual([]);
  });

  it("the list has no file that stopped reading the text or shows it after all", () => {
    const stale = Object.keys(RAW_READS).filter((rel) => { const f = reading.find((r) => r.rel === rel); return !f || shows(f); });
    expect(stale, `${stale.join(", ")}: remove from RAW_READS`).toEqual([]);
  });
});
