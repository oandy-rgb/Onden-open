// A task line that only the LOSING head of a note's body has, on two nodes (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server).
// Two rules meet on every reader that hands a note's text to a person or to the AI, each done in one place and in this order:
//   1. the text the note SHOWS (services/shownBody.ts, migration 255; docs/decisions/sync-merge-is-join.md point 4): two devices changed different paragraphs,
//      so the note shows both heads merged, and the line only the losing head has is in that text (the stored body, the winning head, has no such line);
//   2. the task line's box is its task's status (services/taskLineDisplay.ts taskLinesShown, §2.14 甲), found by the anchors measured on that same text.
// Proved on each reader: search (found by the line's words), the export (one note's Markdown and HTML, and the whole-workspace Markdown zip), the website
// (a publish's candidate) and what the AI reads (getNode, getSlides, a run's scope by notes and by search): every one shows the line, with the task's box,
// while neither text says so. The task's status changed through updateTask with the line writer held back (as a status that arrives while the line keeps an
// old box, §2.14's counterexample): the box in the merged text stays open, the task is done.
// Negative control: a reader that skips step 1 (reads the stored body) loses the line, so its column turns red; the stored text through step 2 alone is
// checked here too.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { letAiIn } from "./helpers/spaceFixtures.js";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { zipEntries } from "./helpers/zipEntries.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { sha256Hex } from "../utils.js";
import { searchNodes } from "../services/nodeSearch.js";
import { buildMarkdownExport, exportedSingleNoteFile } from "../services/exportZip.js";
import { singleNoteExport } from "../modules/website/publishing/servedSite.js";
import { candidateNote } from "../modules/website/publishing/snapshot.js";
import { getNodeTool } from "../services/agentTools/getNode.js";
import { gatherNodes, gatherSearch } from "../services/harness/scope.js";
import { getSlides } from "../modules/slides/deckTools.js";
import { taskLinesShown } from "../services/taskLineDisplay.js";
import { updateTask } from "../modules/tasks/update.js";
import { syncTaskLine } from "../modules/tasks/lines.js";
import { setTaskLineHook } from "../services/taskLineHook.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const LINE = "quetzalmilk";

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
/** A person's save of `text` on `p`, made from `base`, with the base on the stamp as the writer records it (`meta.base`; bodyShownView's `save`). */
async function save(p: Peer, id: string, text: string, base: string): Promise<void> {
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
  await on(p, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id, sha256Hex(base)]));
}
const stored = (p: Peer, id: string) => on(p, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m);
const loaded = async (p: Peer, id: string) => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const projectionKind = (p: Peer, id: string) => on(p, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "none");
/** The box a text shows for the line: " ", "x", or "missing" when the line is not in it. */
const box = (s: string) => new RegExp(`- \\[([ x])\\] buy ${LINE}`).exec(s)?.[1] ?? "missing";

/** The same for the HTML export: the line's checkbox, read from its aria-checked (the only task line of the note). */
const htmlBox = (html: string) => !html.includes(`buy ${LINE}`) ? "missing" : /aria-checked="true"/.test(html) ? "x" : /aria-checked="false"/.test(html) ? " " : "no box";

async function zipText(archive: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of archive as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return [...zipEntries(Buffer.concat(chunks)).entries()].filter(([path]) => path.endsWith(".md")).map(([, data]) => data.toString("utf8")).join("\n");
}

describe.skipIf(!isTestDatabase())("a task line only the losing head has: every reader shows it, with its task's box", () => {
  it("search, export, website and the AI's reads show the line from the merged text, the box from the task", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    for (const p of [a, b]) await on(p, async () => { await p.call("PATCH", `/api/spaces/${p.space}`, { capabilities: { publish: true } }); await awaitAllDispatchers(); });
    await on(a, () => letAiIn(a.ws, a.space));
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    // B writes first (older: its head loses) and adds a task line under the second paragraph; A, later, changes the first (its head wins)
    await save(b, id, BASE.replace("Second paragraph.", `Second paragraph.\n\n- [ ] buy ${LINE} {task}`), BASE);
    await save(a, id, BASE.replace("First paragraph.", "First, by A."), BASE);
    await exchange(b, a);
    await exchange(a, b);

    for (const p of [a, b]) {
      expect(await projectionKind(p, id), `${p.name}: the heads merged, as a view`).toBe("merged");
      expect(box(await stored(p, id)), `${p.name}: the stored body (the winning head) has no such line`).toBe("missing");
      expect(box(await loaded(p, id)), `${p.name}: the note shows it`).toBe(" ");
    }

    // the task is completed with the line writer held back: its status moves, the merged text keeps the open box (and the heads stay)
    const task = await on(a, async () => (await q<{ t: string }>(
      `SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL AND hidden_at IS NULL`, [id])).rows.map((r) => r.t));
    expect(task).toHaveLength(1);
    setTaskLineHook(async () => undefined);
    try {
      await on(a, () => updateTask(a.owner, task[0]!, { status: "done" }));
    } finally {
      setTaskLineHook(syncTaskLine);
    }
    expect(await projectionKind(a, id)).toBe("merged");
    const shownText = await loaded(a, id);
    expect(box(shownText), "the text the note shows still says open").toBe(" ");
    expect(shownText).toContain("First, by A.");

    const read = await on(a, async () => {
      const ctx = { workspaceId: a.ws, actor: a.owner } as never;
      const found = (await searchNodes(a.ws, LINE, a.owner)).find((r) => r.id === id);
      return {
        search: found ? (found.snippet?.text ?? "").includes(LINE) ? "found" : "found, no words" : "not found",
        exportMarkdown: box(await exportedSingleNoteFile(a.owner, a.ws, id, { title: "Plan", markdown: shownText }, "text") ?? ""),
        exportHtml: htmlBox(await singleNoteExport(a.ws, { id, title: "Plan", markdown: shownText }, a.owner)),
        exportZip: box(await zipText(await buildMarkdownExport(a.owner, a.ws))),
        website: box(String((await candidateNote(a.ws, id, a.owner))?.node.markdown ?? "")),
        aiGetNode: box((await getNodeTool.handler({ id } as never, ctx))?.markdown ?? ""),
        aiGetSlides: box(JSON.stringify(await getSlides.handler({ id, offset: 0, limit: 40 }, ctx))),
        aiScopeNotes: box((await gatherNodes(a.ws, a.owner, { ids: [id] })).blocks.join("\n")),
        aiScopeSearch: box((await gatherSearch(a.ws, a.owner, { query: LINE })).blocks.join("\n")),
      };
    });
    expect(read).toEqual({
      search: "found", exportMarkdown: "x", exportHtml: "x", exportZip: "x", website: "x",
      aiGetNode: "x", aiGetSlides: "x", aiScopeNotes: "x", aiScopeSearch: "x",
    });

    // the two steps apart: the boxes over the stored body cannot show a line that body does not have; over the shown text, the task's box
    expect(box(await on(a, async () => taskLinesShown(a.ws, id, await stored(a, id))))).toBe("missing");
    expect(box(await on(a, () => taskLinesShown(a.ws, id, shownText)))).toBe("x");
  }, 600_000);
});
