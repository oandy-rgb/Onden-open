// HISTORY KEEPS EVERY WORD (helpers/historyKeeps.ts states the guarantee): the paths the random simulators do not reach, one named scenario each.
// The random ones ask the same question: syncSimulator (helpers/syncSim/invariants.ts), bundleHistory's "any order of exchanges" and peerKillChaos.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import spacesRouter from "../routes/spaces.js";
import tasksRouter from "../modules/tasks/routes.js";
import { acceptSuggestionItems, createSuggestions } from "../services/aiSuggestions.js";
import { listNoteVersions } from "../services/history/noteVersions.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import type { ActorCtx } from "../types.js";
import { AcceptedTexts } from "./helpers/historyKeeps.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/spaces", spacesRouter);
app.route("/tasks", tasksRouter);
registerShippedModules();

describe.skipIf(!isTestDb)("history keeps every word (DB)", () => {
  let world: Awaited<ReturnType<typeof agentWorld>>;
  beforeAll(async () => {
    world = await agentWorld("kept", { ownWorkspace: { modules: ["tasks"] } });
    workspaceId = world.ws;
    actor = world.owner;
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = await res.json().catch(() => null) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: json };
  };
  const stored = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const versions = async (id: string) => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [id])).rows[0]!.n;

  /** A note whose every accepted save is noted in `kept`. */
  async function note(markdown: string) {
    const kept = new AcceptedTexts();
    const id = randomUUID();
    expect((await call("POST", "/nodes", { id, title: `kept ${id.slice(0, 8)}`, markdown, space_id: world.space })).status).toBe(201);
    kept.accept(id, markdown, "the creation");
    const save = async (text: string, base?: string, headers?: Record<string, string>) => {
      const res = await call("PATCH", `/nodes/${id}`, { markdown: text, ...(base === undefined ? {} : { base_markdown: base }) }, headers);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      kept.accept(id, text, "a save");
      return res.body;
    };
    return { id, kept, save };
  }

  /** The text is a row of the note's history as the API lists it, and restoring that row puts it back. */
  async function restores(id: string, text: string) {
    const rows = (await call("GET", `/nodes/${id}/versions?raw=1`)).body as { id: string; markdown: string }[];
    const row = rows.find((r) => r.markdown === text);
    expect(row, `no history row holds ${JSON.stringify(text)}`).toBeDefined();
    expect((await call("POST", `/nodes/${id}/versions/${encodeURIComponent(row!.id)}/restore`, {})).status).toBe(200);
    expect(await stored(id)).toBe(text);
  }

  it("a merged save: the text the writer sent is its own row of History, restorable", async () => {
    const n = await note("first\n\nsecond");
    await n.save("first, by the tablet\n\nsecond", "first\n\nsecond");
    const answer = await n.save("first\n\nsecond, by the laptop", "first\n\nsecond");
    expect(answer.markdown).toBe("first, by the tablet\n\nsecond, by the laptop"); // merged: neither writer sent this
    expect(await n.kept.unreadable()).toEqual([]);
    // the History page folds one author's saves of five minutes into a row, and still shows the sent text beside the merged one
    const page = (await listNoteVersions(workspaceId, actor, n.id, { raw: false }))!.map((v) => v.markdown);
    expect(page.slice(0, 2)).toEqual(["first, by the tablet\n\nsecond, by the laptop", "first\n\nsecond, by the laptop"]);
    await restores(n.id, "first\n\nsecond, by the laptop");
    expect(await n.kept.unreadable()).toEqual([]);
  });

  // Emptying a note is not a delete: nobody asked for one, so the History page (not only ?raw=1) keeps a row holding the text.
  it.each([
    ["a save from the open note", (text: string) => [{ markdown: "", base_markdown: text }]],
    ["a save that names no base (an API call, an old page)", () => [{ markdown: "" }]],
    ["white space only", (text: string) => [{ markdown: "\n \n", base_markdown: text }]],
    ["no-break spaces only", (text: string) => [{ markdown: "\u00a0\n\u00a0", base_markdown: text }]],
  ])("clearing a note just after writing it (%s): the History page still has the text, restorable", async (_how, bodies) => {
    const n = await note("");
    const text = "## 筆記\n\n寫了很多字\n";
    await n.save("## 筆記\n", "");
    await n.save(text, "## 筆記\n");
    for (const body of bodies(text)) expect((await call("PATCH", `/nodes/${n.id}`, body)).status).toBe(200);
    const page = (await listNoteVersions(workspaceId, actor, n.id, { raw: false }))!;
    const row = page.find((v) => v.markdown === text);
    expect(row, JSON.stringify(page.map((v) => v.markdown))).toBeDefined();
    expect((await call("POST", `/nodes/${n.id}/versions/${encodeURIComponent(row!.id as string)}/restore`, {})).status).toBe(200);
    expect(await stored(n.id)).toBe(text);
  });

  it("two changes of one line: the other writer's and this writer's are both rows", async () => {
    const n = await note("one line");
    await n.save("one line, said differently", "one line");
    await n.save("another line entirely", "one line");
    expect(await n.kept.unreadable()).toEqual([]);
    await restores(n.id, "one line, said differently");
  });

  it("a merge that equals what the note already holds still keeps the text sent, and the note's own text stays the latest", async () => {
    const n = await note("a\nb");
    await n.save("a\nb typed\nc", "a\nb");
    const before = await stored(n.id);
    const answer = await n.save("a\nb typed", "a\nb"); // already in the note: the merge changes nothing
    expect(answer.markdown).toBe(before);
    expect(await stored(n.id)).toBe(before);
    expect(await n.kept.unreadable()).toEqual([]);
    const rows = (await call("GET", `/nodes/${n.id}/versions?raw=1`)).body as { markdown: string }[];
    expect(rows[0]!.markdown).toBe(before);
    // sent again, it is in history already: nothing more is written
    const count = await versions(n.id);
    await n.save("a\nb typed", "a\nb");
    expect(await versions(n.id)).toBe(count);
    await restores(n.id, "a\nb typed");
  });

  it("a save that only re-sends the text it started from mints nothing for it", async () => {
    const n = await note("start");
    await n.save("moved on", "start");
    const count = await versions(n.id);
    expect((await call("PATCH", `/nodes/${n.id}`, { markdown: "start", base_markdown: "start" })).status).toBe(200);
    expect(await versions(n.id)).toBe(count);
  });

  it("a retried save (same Idempotency-Key) is answered again and its text is there once", async () => {
    const n = await note("x\n\ny");
    await n.save("x changed\n\ny", "x\n\ny");
    const key = { "Idempotency-Key": randomUUID() };
    await n.save("x\n\ny changed", "x\n\ny", key);
    const count = await versions(n.id);
    await n.save("x\n\ny changed", "x\n\ny", key);
    expect(await versions(n.id)).toBe(count);
    expect(await n.kept.unreadable()).toEqual([]);
  });

  it("soft delete and undelete keep every version; a save onto the deleted note is refused, never half-taken", async () => {
    const n = await note("to be deleted");
    await n.save("to be deleted, once edited");
    expect((await call("DELETE", `/nodes/${n.id}`)).status).toBeLessThan(300);
    expect(await n.kept.unreadable()).toEqual([]);
    expect((await call("PATCH", `/nodes/${n.id}`, { markdown: "typed after the delete" })).status).toBe(404);
    expect((await call("POST", `/nodes/${n.id}/undelete`)).status).toBeLessThan(300);
    expect(await n.kept.unreadable()).toEqual([]);
    await restores(n.id, "to be deleted");
  });

  it("a move to another space keeps every version", async () => {
    const n = await note("before the move");
    await n.save("before the move, edited");
    const other = (await call("POST", "/spaces", { name: `other ${randomUUID().slice(0, 6)}` })).body.id as string;
    const epoch = (await q<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [workspaceId])).rows[0]!.e;
    const moved = await call("POST", "/spaces/move", { node_id: n.id, to_space_id: other, membership_epoch: epoch });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await n.kept.unreadable()).toEqual([]);
    await restores(n.id, "before the move");
  });

  it("ticking the task of a line rewrites the body: the text before and after are both rows", async () => {
    const n = await note("- [ ] buy milk {task}\n\nnotes");
    const sent = await stored(n.id);
    n.kept.accept(n.id, sent, "the body with its line");
    const task = (await q<{ id: string }>(`SELECT task_id::text AS id FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [n.id])).rows[0];
    expect(task, "the line made a task").toBeDefined();
    expect((await call("PATCH", `/tasks/${task!.id}`, { status: "done" })).status).toBe(200);
    expect(await stored(n.id)).toContain("- [x] buy milk");
    n.kept.accept(n.id, await stored(n.id), "the ticked body");
    expect(await n.kept.unreadable()).toEqual([]);
  });

  it("a block moved to a child note: the whole text before stays restorable", async () => {
    const part = `part${randomUUID().slice(0, 6)}`;
    const block = await note(`# top\n\n## ${part} {考點}\n\nthe first part\n\n## part two\n\nthe second part`);
    const whole = await stored(block.id);
    block.kept.accept(block.id, whole, "the body before the move");
    const ref = (await q<{ r: string }>(`SELECT block_ref AS r FROM block_nodes WHERE note_id = $1 AND label = $2`, [block.id, part])).rows[0]!.r;
    const moved = await call("POST", `/nodes/${block.id}/block-to-child`, { block_ref: ref });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    block.kept.accept(moved.body.child_id, await stored(moved.body.child_id), "the child");
    block.kept.accept(block.id, await stored(block.id), "the note it left");
    expect(await block.kept.unreadable()).toEqual([]);
    await restores(block.id, whole);
  });

  it("an accepted AI suggestion over a note the person has since changed loses neither", async () => {
    const n = await note("alpha\n\nbravo\n");
    const agent = await resolveCurrentActor({ id: world.agent.id, tokenScope: { tokenId: world.agent.tokenScope!.tokenId } }, workspaceId);
    const made = await createSuggestions(workspaceId, {
      actor: agent, proposer: { agentActorId: agent.id, sessionId: null }, nodeId: n.id,
      baseMarkdown: "alpha\n\nbravo\n", proposedMarkdown: "alpha, rewritten by the AI\n\nbravo\n",
    });
    await n.save("alpha\n\nbravo, and what the person wrote since\n");
    await acceptSuggestionItems(workspaceId, { actor, suggestionId: made.suggestionId!, itemIds: "all" });
    expect(await stored(n.id)).toBe("alpha, rewritten by the AI\n\nbravo, and what the person wrote since\n");
    n.kept.accept(n.id, await stored(n.id), "the accepted suggestion");
    expect(await n.kept.unreadable()).toEqual([]);
    // the accept makes its place on the note itself, so it sends exactly what is stored: no text of the AI's change
    // without the person's words is written, and none is kept as a version
    const rows = (await call("GET", `/nodes/${n.id}/versions?raw=1`)).body as { markdown: string }[];
    expect(rows.map((r) => r.markdown)).toContain("alpha, rewritten by the AI\n\nbravo, and what the person wrote since\n");
    expect(rows.map((r) => r.markdown)).not.toContain("alpha, rewritten by the AI\n\nbravo\n");
    await restores(n.id, "alpha\n\nbravo, and what the person wrote since\n");
  });

  it.each([
    ["a plain save", false],
    ["a merged save", true],
  ])("a crash between the body and its version (%s) leaves neither: the save is not answered, and its retry keeps the text", async (_name, merged) => {
    const n = await note("whole before\n\nrest");
    if (merged) await n.save("changed by the other device\n\nrest", "whole before\n\nrest");
    const before = await stored(n.id);
    const sent = "whole before\n\nrest, typed just before the crash";
    const body = { markdown: sent, base_markdown: "whole before\n\nrest" };
    await q(`CREATE OR REPLACE FUNCTION history_keeps_crash() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'crash at the version'; END $$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER history_keeps_crash BEFORE INSERT ON note_versions FOR EACH ROW WHEN (NEW.note_id = '${n.id}') EXECUTE FUNCTION history_keeps_crash()`);
    try {
      const res = await call("PATCH", `/nodes/${n.id}`, body);
      if (res.status < 300) n.kept.accept(n.id, sent, "an answered save"); // answered = owed to history
      expect(await n.kept.unreadable()).toEqual([]);
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      await q(`DROP TRIGGER history_keeps_crash ON note_versions`);
      await q(`DROP FUNCTION history_keeps_crash()`);
    }
    expect(await stored(n.id)).toBe(before);
    await n.save(sent, "whole before\n\nrest");
    expect(await n.kept.unreadable()).toEqual([]);
  });
});
