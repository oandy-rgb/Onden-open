// One idempotency key stands for a whole operation: a request that changes several things and fails part way leaves the key
// unspent, so sending it again with the same key ends like one success. Every writing statement of each operation is failed
// in turn (helpers/statementFaults.ts), and the last one, the COMMIT, also as a lost answer to a COMMIT that happened.
//
// realPostgresAlso: the claim of the key, the savepoints and a transaction left aborted by a failure are the server's.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { IdempotentReplay, withIdempotencyKey } from "../spine/mutate.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { updateNode } from "../services/nodeUpdate.js";
import { redoAgentRun, rewindWorkspace, undoAgentRun, undoRewind } from "../services/history/index.js";
import { reviewEvents } from "../services/eventReview.js";
import { resolveOrCreateTagPath } from "../services/tagHierarchy.js";
import { importObsidian, obsidianImportSchema } from "../modules/importers/obsidian/import.js";
import { createSuggestions } from "../services/aiSuggestions.js";
import { finish, markDelivered, revertSession, startSession } from "../services/agentSessions.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";
import { setAiWrite } from "./helpers/setAiWrite.js";
import { installStatementFaults, underFault } from "./helpers/statementFaults.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();
await installStatementFaults();
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;
type Prepared = {
  /** The operation, as one request would run it. */
  run: () => Promise<unknown>;
  /** What it leaves behind, without the ids that differ between two worlds. */
  state: () => Promise<unknown>;
};

/** The request with its Idempotency-Key, as the HTTP boundary answers it: a committed key is acknowledged, not run again. */
async function send(key: string, run: () => Promise<unknown>): Promise<void> {
  try { await withIdempotencyKey(key, run); } catch (error) { if (!(error instanceof IdempotentReplay)) throw error; }
}

/** Fail each writing statement of the operation in turn, send it again with the same key, and compare with one success. */
async function everyFailureRetries(prepare: () => Promise<Prepared>): Promise<void> {
  const clean = await prepare();
  const { writes } = await underFault(0, "disk_full", () => send(randomUUID(), clean.run));
  const whole = await clean.state();
  expect(writes).toBeGreaterThan(1);
  const wrong: string[] = [];
  for (let at = 1; at <= writes; at++) {
    for (const kind of at === writes ? ["disk_full", "lost_reply"] as const : ["disk_full"] as const) {
      const prepared = await prepare();
      const key = randomUUID();
      // the fault may end the request or be survived by it; either way the second send must complete the operation
      await underFault(at, kind, () => send(key, prepared.run)).catch(() => {});
      await send(key, prepared.run);
      const got = JSON.stringify(await prepared.state());
      if (got !== JSON.stringify(whole)) wrong.push(`${kind} at write ${at}/${writes}: ${got}`);
    }
  }
  expect(wrong, `one success leaves ${JSON.stringify(whole)}`).toEqual([]);
}

const bodies = async (w: World, ids: string[]) => Promise.all(ids.map(async (id) => (await w.body(id)).replace(/ \^[\w-]+$/gm, "")));
const eventsOn = async (ids: string[], type: string) => Promise.all(ids.map(async (id) =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE target_id = $1 AND event_type = $2`, [id, type])).rows[0]!.n)));

/** Two notes a resident agent rewrote, one after the other: one run. */
async function agentRun() {
  const w = await agentWorld("run");
  const agent = await persistActor(w.ws, { id: "", name: `Run ${randomUUID()}`, role: "editor", type: "agent" });
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [w.space, agent.id]);
  const ids = [await w.note("before one\n"), await w.note("before two\n")];
  await updateNode(w.ws, ids[0]!, { markdown: "agent one\n" }, { actor: agent });
  await updateNode(w.ws, ids[1]!, { markdown: "agent two\n" }, { actor: agent });
  const first = (await q<{ id: string }>(`SELECT min(id)::text AS id FROM domain_events WHERE actor_id = $1`, [agent.id])).rows[0]!.id;
  const runId = `legacy:${agent.id}:${first}`;
  const state = async () => ({ bodies: await bodies(w, ids), saves: await eventsOn(ids, "NODE_UPDATED") });
  return { w, ids, runId, state };
}

/** Two notes changed after the moment `at`. */
async function changedSince() {
  const w = await agentWorld("rewind");
  const ids = [await w.note("then one\n"), await w.note("then two\n")];
  await new Promise((done) => setTimeout(done, 15));
  const at = new Date();
  await new Promise((done) => setTimeout(done, 15));
  await updateNode(w.ws, ids[0]!, { markdown: "now one\n" }, { actor: w.owner });
  await updateNode(w.ws, ids[1]!, { markdown: "now two\n" }, { actor: w.owner });
  const rewind = () => rewindWorkspace(w.ws, { at, restoreIds: ids, undeleteIds: [], deleteIds: [] }, { actor: w.owner });
  const state = async () => ({ bodies: await bodies(w, ids), saves: await eventsOn(ids, "NODE_UPDATED") });
  return { w, ids, rewind, state };
}

/** A folder with a database, a parent folder and two notes in it, one with a tag. `again` is the shape the app's own
 *  import sends (a named source, upsert); without it every run of the request would make new notes. */
async function folderImport(again: boolean) {
  const w = await agentWorld("imp");
  const request = obsidianImportSchema.parse({
    ...(again ? { source: { id: randomUUID(), name: "vault" }, upsert: true } : {}),
    files: [
      { path: `課${w.stamp}/甲 ${w.stamp}.md`, content: `---\ntags: [t${w.stamp}]\n---\nfirst\n` },
      { path: `課${w.stamp}/乙 ${w.stamp}.md`, content: "second\n" },
      // a database as well, once: its rows are the same in either shape
      ...(again ? [{ path: `書${w.stamp}.csv`, content: "Name,Pages\nA,1\nB,2\n" }] : []),
    ],
  });
  const mine = `%${w.stamp}%`;
  const state = async () => ({
    notes: (await q(
      `SELECT replace(c.title, $2, '') AS title, c.node_type, replace(p.title, $2, '') AS parent,
              (SELECT count(*) FROM node_tags t WHERE t.node_id = c.id) AS tags,
              (SELECT count(*) FROM node_attributes a WHERE a.node_id = c.id AND a.key = 'Pages') AS pages
         FROM content_nodes c LEFT JOIN content_nodes p ON p.id = c.parent_id
        WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
          AND (c.title LIKE $3 OR p.title LIKE $3 OR c.id IN (SELECT node_id FROM node_tags nt JOIN content_nodes tg ON tg.id = nt.tag_id WHERE tg.title LIKE $3))
        ORDER BY 1, 2, 3, 4, 5`, [w.ws, w.stamp, mine])).rows,
  });
  return { run: () => importObsidian(w.owner, async () => request), state };
}

describe.skipIf(!isTestDb)("a key is spent only when the whole operation is done", { timeout: 600_000 }, () => {
  it("undoing an agent run over several notes", async () => {
    await everyFailureRetries(async () => {
      const { w, ids, runId, state } = await agentRun();
      return { run: () => undoAgentRun(w.ws, runId, ids, { actor: w.owner }), state };
    });
  });

  it("redoing it", async () => {
    await everyFailureRetries(async () => {
      const { w, ids, runId, state } = await agentRun();
      await undoAgentRun(w.ws, runId, ids, { actor: w.owner });
      return { run: () => redoAgentRun(w.ws, runId, ids, { actor: w.owner }), state };
    });
  });

  it("going back to a moment, and undoing that", async () => {
    await everyFailureRetries(async () => {
      const { rewind, state } = await changedSince();
      return { run: rewind, state };
    });
    await everyFailureRetries(async () => {
      const { w, ids, rewind, state } = await changedSince();
      const { rewind_id } = await rewind();
      return { run: () => undoRewind(w.ws, rewind_id!, ids, { actor: w.owner }), state };
    });
  });

  it("rejecting several agent changes from the inbox", async () => {
    await everyFailureRetries(async () => {
      const { w, ids, state } = await agentRun();
      const events = (await q<{ id: string }>(
        `SELECT id::text FROM domain_events WHERE target_id = ANY($1::text[]) AND actor_type = 'ai_agent' AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id`,
        [ids])).rows.map((r) => r.id);
      const reviews = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM event_reviews WHERE event_id = ANY($1::bigint[])`, [events])).rows[0]!.n);
      return {
        run: () => reviewEvents(w.owner, w.ws, events, "reject"),
        state: async () => ({ ...await state(), reviewed: await reviews() }),
      };
    });
  });

  it("reverting a whole AI session that left suggestions on several notes", async () => {
    await everyFailureRetries(async () => {
      const w = await agentWorld("session");
      await setAiWrite(w.agent.id, "suggest");
      const agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
      const mention = `@${w.handle} tidy`;
      const nodeId = await w.note(`${mention}\n`);
      const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: mention } });
      const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
      const runner = await sessionActor(delivered, agent);
      const ids = [await w.note("alpha\n"), await w.note("beta\n")];
      for (const id of ids) {
        await createSuggestions(w.ws, {
          actor: runner, proposer: { agentActorId: w.agent.id, sessionId: session.id }, nodeId: id, proposedMarkdown: "changed\n",
        });
      }
      await finish(session.id, { actor: runner, status: "completed", markdown: "done" });
      return {
        run: () => revertSession(session.id, { actor: w.owner }),
        state: async () => ({
          items: (await q<{ status: string }>(
            `SELECT i.status FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions s ON s.id = i.suggestion_id WHERE s.session_id = $1 ORDER BY 1`,
            [session.id])).rows.map((r) => r.status),
          rejections: await eventsOn(ids, "AI_SUGGESTION_REJECTED"),
        }),
      };
    });
  });

  it("making a tag path of several levels", async () => {
    await everyFailureRetries(async () => {
      const w = await agentWorld("path");
      const names = [`甲${w.stamp}`, "乙", "丙"];
      return {
        run: () => resolveOrCreateTagPath(w.ws, names.join("/"), w.owner),
        state: async () => (await q<{ n: string }>(
          `WITH RECURSIVE chain AS (
             SELECT id, 1 AS depth FROM content_nodes WHERE workspace_id = $1 AND parent_id IS NULL AND title = $2 AND node_type = 'class_tag' AND deleted_at IS NULL
             UNION ALL SELECT c.id, chain.depth + 1 FROM content_nodes c JOIN chain ON c.parent_id = chain.id WHERE c.node_type = 'class_tag' AND c.deleted_at IS NULL)
           SELECT string_agg(depth::text, ',' ORDER BY depth) AS n FROM chain`, [w.ws, names[0]])).rows[0]!.n,
      };
    });
  });

  it("importing a folder", async () => { await everyFailureRetries(() => folderImport(true)); });

  it("importing files that name no source", async () => { await everyFailureRetries(() => folderImport(false)); });
});
