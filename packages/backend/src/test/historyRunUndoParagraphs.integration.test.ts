// Undoing an AI run takes its changes back paragraph by paragraph (services/noteMerge/undo.ts): what a person did
// not touch is the text of before the run, what they changed after it stays and is the only conflict, what the run
// added goes, and no paragraph is held twice. The assembled routes, real actors.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));

import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import historyRouter from "../routes/history.js";
import { updateNode } from "../services/nodeUpdate.js";
import type { ActorCtx } from "../types.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { ALIGN_VERSION_TIMES_SQL } from "./helpers/alignVersionTimes.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

const A = "買牛奶和蛋", B = "這週要跟房東談續約", NEW = "會議紀錄放在雲端";
const A2 = `${A} 記得比價`, B2 = `${B} 先查行情`;
const doc = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;

describe.skipIf(!isTestDb)("undoing an AI run, paragraph by paragraph", () => {
  let w: Awaited<ReturnType<typeof agentWorld>>;
  beforeAll(async () => {
    w = await agentWorld("undopara", { ownWorkspace: { modules: [] } });
    WS = w.ws;
  });

  const call = async (actor: ActorCtx, path: string, json: unknown) => {
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    app.route("/api/history", historyRouter);
    const r = await app.request(`/api/history${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const edit = (who: ActorCtx, id: string, markdown: string) => updateNode(w.ws, id, { markdown }, { actor: who });
  const conflictsOf = async (note: string) => (await q<{ payload: { conflicts: Array<{ incoming: string; current: string }> } }>(
    `SELECT payload FROM domain_events WHERE target_id = $1 AND event_type = 'BODY_CONFLICT' ORDER BY id`, [note]))
    .rows.flatMap((r) => r.payload.conflicts.map((c) => ({ incoming: c.incoming.trim(), current: c.current.trim() })));

  /** `before` written by a person, `agent` saved by the AI, `person` saved on top, then the run undone. `mixed`: the undo is expected to take
   *  nothing out and say so, saving nothing. */
  async function scenario(before: string, agent: string, person: string, { mixed = false } = {}) {
    const note = await w.note(before);
    await edit(w.agent, note, agent);
    const run = await runOf(note);
    await edit(w.owner, note, person);
    const undone = await call(w.owner, `/agent-runs/${run}/undo`, { node_ids: [note] });
    expect(undone).toMatchObject({ status: 200, body: mixed ? { undone: [], conflicts: [], mixed: [note] } : { undone: [note] } });
    return { note, run, body: await w.body(note), conflicts: await conflictsOf(note), reported: undone.body.conflicts as string[] };
  }
  const redo = async (r: { run: string; note: string }) => call(w.owner, `/agent-runs/${r.run}/redo`, { node_ids: [r.note] });
  /** domain_events is append-only; a fixture may bend that on its own connection. */
  async function stamp(id: string, at: Date) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(`UPDATE domain_events SET created_at = $2 WHERE id = $1::bigint`, [id, at]);
      await client.query(ALIGN_VERSION_TIMES_SQL);
      await client.query("COMMIT");
    } finally { client.release(); }
  }
  // A legacy run is cut by time, so each one is moved to a day of its own.
  let days = 1;
  async function runOf(note: string) {
    const id = (await q<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE target_id = $1 AND actor_id = $2 AND payload ? 'body_hash' ORDER BY domain_events.id LIMIT 1`, [note, w.agent.id])).rows[0]!.id;
    await stamp(id, new Date(Date.now() - ++days * 86_400_000));
    return `legacy:${w.agent.id}:${id}`;
  }

  it("the reported loss: an untouched paragraph is not held twice, and only the edited one conflicts (#3462)", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(`${A2} 明天去`, B2, NEW));
    expect(r.body).toBe(doc(`${A2} 明天去`, B));
    expect(r.conflicts).toEqual([{ incoming: `${A2} 明天去`, current: A }]);
    expect(r.reported).toEqual([r.note]);
  });

  it("the person edits the start of the paragraph", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(`明天${A2}`, B2, NEW));
    expect(r.body).toBe(doc(`明天${A2}`, B));
    expect(r.conflicts).toEqual([{ incoming: `明天${A2}`, current: A }]);
  });

  it("the run added no paragraph", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2), doc(`${A2} 明天去`, B2));
    expect(r.body).toBe(doc(`${A2} 明天去`, B));
    expect(r.conflicts).toHaveLength(1);
  });

  it.each([
    ["first", doc("待辦事項 好 我", "待辦事項 好"), doc("待辦事項 好 我", "待辦事項")],
    ["second", doc("待辦事項 好", "待辦事項 好 我"), doc("待辦事項", "待辦事項 好 我")],
  ])("two paragraphs with the same words, the person edits the %s", async (_which, person, expected) => {
    const r = await scenario(doc("待辦事項", "待辦事項"), doc("待辦事項 好", "待辦事項 好"), person);
    expect(r.body).toBe(expected);
    expect(r.conflicts).toEqual([{ incoming: "待辦事項 好 我", current: "待辦事項" }]);
  });

  it("the person deleted a paragraph the run had changed: it stays deleted", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(B2, NEW));
    expect(r.body).toBe(doc(B));
    expect(r.conflicts).toEqual([{ incoming: "", current: A }]);
  });

  it("the person moved the paragraphs before the undo: their order stays, each goes back", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(NEW, B2, A2));
    expect(r.body).toBe(doc(B, A));
    expect(r.conflicts).toEqual([]);
  });

  // Chinese has no spaces, so a paragraph with a few characters more is one other "word": text held twice is seen only mark by mark.
  const MARKET = "今天早上去市場買菜", HOME = "下午回家煮飯，晚上洗碗";
  it.each([
    ["one paragraph cut in two", doc(`${MARKET}，${HOME}`), doc(MARKET, HOME), doc(`${MARKET}和水果`, HOME)],
    ["two paragraphs joined", doc("今天去市場買菜", "然後回家煮飯"), doc("今天去市場買菜，然後回家煮飯"), doc("今天去市場買菜，然後回家煮飯好累")],
    ["a line turned into a list", doc("要買牛奶、雞蛋、麵包"), doc("- 要買牛奶\n- 雞蛋\n- 麵包"), doc("- 要買牛奶兩瓶\n- 雞蛋\n- 麵包")],
  ])("Chinese, %s by the run and then typed in: nothing is held twice, and nothing could go back alone", async (_which, before, agent, person) => {
    const r = await scenario(before, agent, person, { mixed: true });
    expect(r.body).toBe(person);
    expect(r.conflicts).toEqual([]);
  });

  it("the run cut a paragraph in two and the person deleted the second: the first is still there, and redo does not put the second back", async () => {
    const first = "今天早上去市場買菜。", rest = "下午回家煮飯。晚上洗碗。";
    const r = await scenario(doc(first + rest), doc(first, rest), doc(first), { mixed: true });
    expect(r.body).toBe(doc(first));
    expect(await redo(r)).toMatchObject({ status: 200, body: { undone: [], skipped: [r.note] } });
    expect(await w.body(r.note)).toBe(doc(first));
  });

  // The person only put an empty line before the run's line: the line stands as a paragraph of its own, which the undo cannot tell from one the
  // person wrote. The undo takes nothing out, and is no undo a redo could put back a second time.
  it.each([
    ["under a heading", "## 會議\n討論預算\n", "## 會議\n討論預算\n結論是下週再談\n", "## 會議\n討論預算\n\n結論是下週再談\n"],
    ["a note of one line", "跟房東談續約\n", "跟房東談續約\n晚上洗碗\n", "跟房東談續約\n\n晚上洗碗\n"],
  ])("an empty line put before the run's line, %s: the undo says it took nothing back, and redo adds nothing", async (_which, before, agent, person) => {
    const r = await scenario(before, agent, person, { mixed: true });
    expect(r.body).toBe(person);
    expect(await redo(r)).toMatchObject({ status: 200, body: { undone: [], skipped: [r.note] } });
    expect(await w.body(r.note)).toBe(person);
  });

  it("redo puts back only what the undo took out: a paragraph the person deleted after the undo stays deleted", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(`${A2} 明天去`, B2, NEW));
    expect(r.body).toBe(doc(`${A2} 明天去`, B));
    await edit(w.owner, r.note, doc(`${A2} 明天去`));
    expect(await redo(r)).toMatchObject({ status: 200, body: { undone: [r.note] } });
    expect(await w.body(r.note)).toBe(doc(`${A2} 明天去`, NEW));
  });

  it("redo brings the run's text back and leaves the person's paragraph", async () => {
    const r = await scenario(doc(A, B), doc(A2, B2, NEW), doc(`${A2} 明天去`, B2, NEW));
    await call(w.owner, `/agent-runs/${r.run}/redo`, { node_ids: [r.note] });
    expect(await w.body(r.note)).toBe(doc(`${A2} 明天去`, B2, NEW));
  });

  it("a person writing between two of the run's writes: the same, stretch by stretch", async () => {
    const note = await w.note(doc(A, B));
    await edit(w.agent, note, doc(A2, B2, NEW));
    const run = await runOf(note);
    await edit(w.owner, note, doc(`${A2} 明天去`, B2, NEW));
    await edit(w.agent, note, doc(`${A2} 明天去`, B2, NEW, "帶環保袋"));
    const last = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND payload ? 'body_hash' ORDER BY domain_events.id DESC LIMIT 1`, [note])).rows[0]!.id;
    await stamp(last, new Date(Date.now() - days * 86_400_000 + 1000));
    await call(w.owner, `/agent-runs/${run}/undo`, { node_ids: [note] });
    expect(await w.body(note)).toBe(doc(`${A2} 明天去`, B));
  });
});
