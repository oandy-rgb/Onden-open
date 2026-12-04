// A task written as a line of a note (`- [ ] milk {task}`) on two nodes (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, batch 4c;
// the owner's answer 甲: the task is the truth). Two nodes of this process (helpers/distSim/realNode.ts: PGlite databases, or databases of the real server of
// DATABASE_URL). What is proved, each by a test that fails when its mechanism is taken out:
//   T1  the counterexample of §2.14: A sets the task back to open, B (not having seen that) edits ANOTHER paragraph of the note; after the exchange, and after a
//       later save of the note on either node, the task is open on both — a line the save did not change never writes its task (modules/tasks/blockTasks.ts);
//       also when B's editor still holds its text from before the exchange (the old box) and saves another paragraph with it as base_markdown.
//   T2  each node changes the same line (A ticks it, B renames it): after the exchange the task is the same on both, and the box and the text every reader shows
//       (services/taskLineDisplay.ts: the editor's lines, the export, the website) are the task's on both: the box and the task's status never part.
//   T3  the export (Markdown and HTML) and the website show the same box for the line: the task's status, also when the stored text still says otherwise.
//   T4  what the AI reads of the note (the MCP / agent tools getNode and getSlides, a run's scope by notes and by search) shows the same box.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { apiOnError } from "../httpError.js";
import tasksRouter from "../modules/tasks/routes.js";
import nodesRouter from "../routes/nodes.js";
import { taskLinesShown } from "../services/taskLineDisplay.js";
import { candidateNote } from "../modules/website/publishing/snapshot.js";
import type { ActorCtx } from "../types.js";
import { getNodeTool } from "../services/agentTools/getNode.js";
import { gatherNodes, gatherSearch } from "../services/harness/scope.js";
import { getSlides } from "../modules/slides/deckTools.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A holds a world; B joins it by snapshot; A admits B. Every module on in both. */
async function pair(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b };
}

/** The notes' and the tasks' routes as the owner of `p`. */
function routesOf(p: Peer) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", p.owner); await next(); });
  app.route("/api/tasks", tasksRouter);
  app.route("/api/nodes", nodesRouter);
  return (method: string, path: string, body?: unknown): Promise<any> => onNode(p.node, async () => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`);
    await awaitAllDispatchers();
    return res.json();
  });
}

const stored = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown);
const taskOf = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ id: string; title: string; status: string }>(
  `SELECT t.id::text, t.title, s.value AS status FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id
     LEFT JOIN node_attributes s ON s.node_id = t.id AND s.key = '_task_status'
    WHERE b.note_id = $1 AND b.hidden_at IS NULL`, [note])).rows[0]!);
/** What the editor loads and saves over (GET /api/nodes/:id): the text the note shows (services/shownBody.ts). While its body holds two heads that is their
 *  merge, not the stored body (the winning head): a save made from the stored body would send that head's old box as a change of the line. */
const editorText = async (p: Peer, id: string) => (await routesOf(p)("GET", `/api/nodes/${id}`)).markdown as string;
/** What every reader shows of the note's text (the editor's lines, the export, the website): services/taskLineDisplay.ts. */
const shown = (p: Peer, id: string) => onNode(p.node, async () => taskLinesShown(p.ws, id, await editorText(p, id)));
/** Both ways, until a round stores nothing. */
async function settle(a: Peer, b: Peer): Promise<void> {
  for (let round = 0; round < 6; round++) {
    const stored = (await exchange(a, b)).stored + (await exchange(b, a)).stored;
    if (stored === 0) return;
  }
  throw new Error("still storing after 6 rounds");
}

describe.skipIf(!isTestDatabase())("a task line on two nodes: the task is the truth (§2.14 甲)", () => {
  it("T1: A reopens the task, B edits another paragraph without having seen it: the task stays open on both, also after a later save on either node", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Groceries", markdown: "- [x] milk {task}\n\nfirst paragraph\n", space_id: a.space })).id as string;
    await settle(a, b);
    const task = (await taskOf(a, host)).id;
    expect((await taskOf(b, host)).status).toBe("done");

    await onA("PATCH", `/api/tasks/${task}`, { status: "todo" }); // the phone: back to open (its line is unticked on A)
    const bEditor = (await editorText(b, host)).replace("first paragraph", "first paragraph, edited on B");
    await onB("PATCH", `/api/nodes/${host}`, { markdown: bEditor }); // the desktop
    await settle(a, b);
    for (const p of [a, b]) {
      expect((await taskOf(p, host)).status, `${p.name}: the task A reopened`).toBe("todo");
      expect(await shown(p, host), `${p.name}: what readers show`).toMatch(/^- \[ \] milk \{task\}/);
    }
    expect(await stored(b, host)).toBe(await stored(a, host));

    // B's editor still holds the text it saved before the exchange (the old ticked box): it saves another paragraph with that text as its base, as the
    // client does (base_markdown). B still has not seen A's reopening on screen; the save merges over what the note shows and keeps the task open
    await onB("PATCH", `/api/nodes/${host}`, { markdown: bEditor.replace("edited on B", "edited on B, stale editor"), base_markdown: bEditor });
    await settle(a, b);
    for (const p of [a, b]) {
      expect((await taskOf(p, host)).status, `${p.name}: after B's save from its editor's old text`).toBe("todo");
      expect(await shown(p, host)).toMatch(/^- \[ \] milk \{task\}\n\nfirst paragraph, edited on B, stale editor\n/);
    }

    // a later save of the note on each node, of another paragraph: the line's old box never writes the task back
    await onB("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(b, host)).replace("edited on B", "edited on B again") });
    await onA("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(a, host)) + "\nlast paragraph on A\n" });
    await settle(a, b);
    for (const p of [a, b]) {
      expect((await taskOf(p, host)).status, `${p.name}: after later saves`).toBe("todo");
      expect(await shown(p, host)).toMatch(/^- \[ \] milk \{task\}/);
    }
  }, 600_000);

  it("T2: A ticks the line, B renames it, neither having seen the other: one task, the same on both, and every reader shows the task's box and title", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Chores", markdown: "- [ ] water plants {task}\n\nnotes\n", space_id: a.space })).id as string;
    await settle(a, b);
    await onA("PATCH", `/api/tasks/${(await taskOf(a, host)).id}`, { status: "done" }); // ticked: the editor's box writes the task
    await onB("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(b, host)).replace("water plants", "water the plants") }); // renamed in the text
    await settle(a, b);
    const [ta, tb] = [await taskOf(a, host), await taskOf(b, host)];
    expect(tb).toEqual(ta);
    expect(ta.status, "A's tick").toBe("done");
    expect(ta.title, "B's rename").toBe("water the plants");
    for (const p of [a, b]) {
      const line = (await shown(p, host)).split("\n")[0];
      expect(line, `${p.name}: the box and title the task has`).toBe(`- [x] water the plants {task}`);
    }
    // and a later save of another paragraph on B keeps both
    await onB("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(b, host)).replace("notes", "more notes") });
    await settle(a, b);
    for (const p of [a, b]) expect(await taskOf(p, host), p.name).toEqual(ta);
  }, 600_000);

  it("T3: the export (Markdown and HTML) and the website show the task's box, the same on both nodes, while the stored text still says otherwise", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    await onNode(a.node, async () => { await a.call("PATCH", `/api/spaces/${a.space}`, { capabilities: { publish: true } }); await awaitAllDispatchers(); });
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Errands", markdown: "- [x] post the letter {task}\n\nsecond\n", space_id: a.space })).id as string;
    await settle(a, b);
    await onA("PATCH", `/api/tasks/${(await taskOf(a, host)).id}`, { status: "todo" });
    await onB("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(b, host)).replace("second", "second, on B") });
    await settle(a, b);
    const results: Record<string, unknown>[] = [];
    for (const p of [a, b]) {
      const md = await stored(p, host);
      expect(md, `${p.name}: the stored text still holds the old box (what the readers must not show)`).toMatch(/^- \[x\] post the letter/);
      const on = routesOf(p);
      const exported = (await on("POST", `/api/nodes/${host}/export-preview`, { title: "Errands", markdown: md, format: "markdown" })).markdown as string;
      const html = (await on("POST", `/api/nodes/${host}/export-preview`, { title: "Errands", markdown: md, format: "html" })).html as string;
      const site = String((await onNode(p.node, () => candidateNote(p.ws, host, p.owner)))?.node.markdown ?? "not on the site");
      const box = (s: string) => /- \[([ x])\] post the letter/.exec(s)?.[1];
      results.push({ markdown: box(exported), html: /aria-checked="(true|false)"/.exec(html)?.[1], site: box(site) });
    }
    expect(results[0]).toEqual({ markdown: " ", html: "false", site: " " });
    expect(results[1]).toEqual(results[0]);
  }, 600_000);

  it("T4: what the AI reads (getNode, getSlides, a run's scope by notes and by search) shows the task's box, the same on both nodes, while the stored text still says otherwise", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    await onNode(a.node, async () => { await a.call("PATCH", `/api/spaces/${a.space}`, { capabilities: { external_ai: true } }); await awaitAllDispatchers(); });
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Parcels", markdown: "- [x] collect the parcel {task}\n\nsecond\n", space_id: a.space })).id as string;
    await settle(a, b);
    await onA("PATCH", `/api/tasks/${(await taskOf(a, host)).id}`, { status: "todo" });
    await onB("PATCH", `/api/nodes/${host}`, { markdown: (await editorText(b, host)).replace("second", "second, on B") });
    await settle(a, b);
    const box = (s: string) => /- \[([ x])\] collect the parcel/.exec(s)?.[1];
    const results: Record<string, unknown>[] = [];
    for (const p of [a, b]) {
      expect(await stored(p, host), `${p.name}: the stored text still holds the old box`).toMatch(/^- \[x\] collect the parcel/);
      const read = await onNode(p.node, async () => ({
        getNode: (await getNodeTool.handler({ id: host } as never, { workspaceId: p.ws, actor: p.owner } as never))?.markdown ?? "not read",
        byNotes: (await gatherNodes(p.ws, p.owner, { ids: [host] })).blocks.join("\n"),
        bySearch: (await gatherSearch(p.ws, p.owner, { query: "parcel" })).blocks.join("\n"),
        getSlides: JSON.stringify(await getSlides.handler({ id: host, offset: 0, limit: 40 }, { workspaceId: p.ws, actor: p.owner } as never)),
      }));
      results.push({ getNode: box(read.getNode), byNotes: box(read.byNotes), bySearch: box(read.bySearch), getSlides: box(read.getSlides) });
    }
    expect(results[0]).toEqual({ getNode: " ", byNotes: " ", bySearch: " ", getSlides: " " });
    expect(results[1]).toEqual(results[0]);
  }, 600_000);
});
