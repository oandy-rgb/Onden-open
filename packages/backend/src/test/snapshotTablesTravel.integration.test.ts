// The tables a snapshot carried with genesis stamps only travel by change bundle (migration 236; own-node transport §2.11, batch 5). For EACH of them, on two real
// databases that joined from one snapshot: a write on one node is a unit that reaches the other (unit); two nodes that both wrote the same row end with the same rows
// and the same stamps in either order, the losing write kept as a head a person can see (merge); two rows with one natural key made on two nodes settle the same
// way on both (natural key, where the table has one); a received value no honest writer makes is refused whole and nothing is written (received check).
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { localDayId } from "../localDay.js";
import { editFocus, endFocus, focusOfDay, startFocus } from "../modules/tasks/focus.js";
import { removeActor } from "../services/actors.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, exchange, expectSame, nodeIdOf, peerOf, peerStateOf, resendAll, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Two nodes holding one workspace (B joined from A's snapshot), each taking the other's bundles; a note of A's space both hold, and the AI actor of the workspace. */
async function pair(): Promise<{ a: Peer; b: Peer; note: string; agent: string }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  const note = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { title: `Shared ${randomUUID().slice(0, 6)}`, markdown: "a line", space_id: a.space })).id as string);
  const agent = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM actors WHERE workspace_id = $1 AND type = 'agent' ORDER BY id LIMIT 1`, [a.ws])).rows[0]!.id);
  await exchange(a, b);
  return { a, b, note, agent };
}
const as = (p: Peer, sql: string, params: unknown[]) => onNode(p.node, () => writeAsOwner(p, sql, params));
const one = <T>(p: Peer, sql: string, params: unknown[]) => onNode(p.node, async () => (await q<T & object>(sql, params)).rows[0]);
/** Both orders of one exchange from the same state are not reachable with two databases only; each node takes the other's, then the first takes back. */
async function settle(a: Peer, b: Peer, label: string): Promise<void> {
  await exchange(a, b); await exchange(b, a); await exchange(a, b);
  await expectSame(a, b, label);
  // one more round stores nothing, and a full resend is taken without a change
  const again = await exchange(b, a);
  expect(again.stored, `${label}: one more round`).toBe(0);
  expect((await resendAll(a, b)).stored, `${label}: a full resend`).toBe(0);
}
/** The other heads a node holds of one table: the writes that lost, which a person sees as a conflict. */
const headsOf = (p: Peer, table: string) => onNode(p.node, async () =>
  Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2`, [p.ws, table])).rows[0]!.n));
const stampedField = (p: Peer, table: string, row: string, field: string) => one<{ origin: string }>(p, `SELECT origin FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [p.ws, table, row, field]);

type Row = Extract<ChangeBundle["items"][number], { kind: "row" }>;
const rowsOf = (bundle: ChangeBundle, table: string): Row[] => bundle.items.filter((i): i is Row => i.kind === "row" && i.table === table);
const refusalOf = (b: Peer, bundle: ChangeBundle) => take(b, bundle).then(() => null, (e: { code?: string; message?: string }) => ({ code: e.code, message: String(e.message) }));

describe.skipIf(!isTestDb)("the tables a snapshot carried with genesis stamps only travel by bundle (migration 236)", () => {
  it("ai_edit_suggestions and their items: a suggestion made on one node and decided on the other reaches both; two decisions of one item end the same on both, the other one kept as a head", async () => {
    const { a, b, note, agent } = await pair();
    const sug = randomUUID(), item = randomUUID();
    await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', 'h1')`, [sug, a.ws, a.space, note, agent]);
    await as(a, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $2, 0, 'replace', 'a line', 'a better line')`, [item, sug]);
    // unit: the row and the item are stamped by the node that wrote them, and arrive
    expect(await stampedField(a, "ai_edit_suggestions", sug, "*")).toBeDefined();
    await exchange(a, b);
    expect(await one(b, `SELECT status FROM ai_edit_suggestion_items WHERE id = $1`, [item])).toEqual({ status: "pending" });
    // the item's workspace is its suggestion's (the column a stamp files it under)
    expect(await one(b, `SELECT workspace_id::text AS w FROM ai_edit_suggestion_items WHERE id = $1`, [item])).toEqual({ w: b.ws });
    // merge: A accepts, B (not knowing) rejects; one decision wins on both, the other is a head
    await as(a, `UPDATE ai_edit_suggestion_items SET status = 'accepted', decided_by = $2, decided_at = now() WHERE id = $1`, [item, a.owner.id]);
    await as(b, `UPDATE ai_edit_suggestion_items SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`, [item, b.owner.id]);
    await settle(a, b, "two decisions");
    const [sa, sb] = [await one<{ status: string }>(a, `SELECT status FROM ai_edit_suggestion_items WHERE id = $1`, [item]), await one<{ status: string }>(b, `SELECT status FROM ai_edit_suggestion_items WHERE id = $1`, [item])];
    expect(sa).toEqual(sb);
    expect(["accepted", "rejected"]).toContain(sa!.status);
    expect((await headsOf(a, "ai_edit_suggestion_items"))).toBeGreaterThan(0);
  }, 600_000);

  it("ai_edit_suggestion_items: two items with one (suggestion, seq) made under two ids keep the one made first on both nodes, whichever came first", async () => {
    const { a, b, note, agent } = await pair();
    const sug = randomUUID();
    await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', 'h2')`, [sug, a.ws, a.space, note, agent]);
    await exchange(a, b);
    const [first, second] = [randomUUID(), randomUUID()];
    await as(a, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $2, 0, 'replace', 'a line', 'from A')`, [first, sug]);
    await as(b, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $2, 0, 'replace', 'a line', 'from B')`, [second, sug]);
    const toB = await exchange(a, b);
    expect(toB.duplicateRows.map((d) => [d.table, d.kept, d.lost])).toEqual([["ai_edit_suggestion_items", first, second]]);
    await settle(a, b, "one natural key, two ids");
    for (const p of [a, b]) expect(await one(p, `SELECT array_agg(id::text) AS ids FROM ai_edit_suggestion_items WHERE suggestion_id = $1`, [sug])).toEqual({ ids: [first] });
  }, 600_000);

  it("actor_prefs: a preference set on one node reaches the other; set on both, the later write wins on both and the other is a head", async () => {
    const { a, b } = await pair();
    await as(a, `INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, 'navLayout', '["inbox"]'::jsonb) ON CONFLICT (actor_id, key) DO UPDATE SET value = EXCLUDED.value`, [a.owner.id]);
    expect(await stampedField(a, "actor_prefs", `${a.owner.id}/navLayout`, "*")).toBeDefined();
    await exchange(a, b);
    expect(await one(b, `SELECT value FROM actor_prefs WHERE actor_id = $1 AND key = 'navLayout'`, [b.owner.id])).toEqual({ value: ["inbox"] });
    await as(a, `UPDATE actor_prefs SET value = '["tasks"]'::jsonb, updated_at = now() WHERE actor_id = $1 AND key = 'navLayout'`, [a.owner.id]);
    await as(b, `UPDATE actor_prefs SET value = '["calendar"]'::jsonb, updated_at = now() WHERE actor_id = $1 AND key = 'navLayout'`, [b.owner.id]);
    await settle(a, b, "two preferences");
    expect(await one(a, `SELECT value FROM actor_prefs WHERE actor_id = $1 AND key = 'navLayout'`, [a.owner.id])).toEqual({ value: ["calendar"] });
    expect((await headsOf(b, "actor_prefs"))).toBeGreaterThan(0);
  }, 600_000);

  it("review_states: a card graded first on both nodes is one row (its id comes from the card and the person); its progress is the same on both, the other review a head", async () => {
    const { a, b, note } = await pair();
    await as(a, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"due":"2026-12-01","reps":1}')`, [a.ws, note, a.owner.id]);
    await as(b, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"due":"2026-11-25","reps":1}')`, [b.ws, note, b.owner.id]);
    const ids = [await one<{ id: string }>(a, `SELECT id::text FROM review_states WHERE node_id = $1`, [note]), await one<{ id: string }>(b, `SELECT id::text FROM review_states WHERE node_id = $1`, [note])];
    expect(ids[0]).toEqual(ids[1]);
    await settle(a, b, "two first reviews");
    const progress = (p: Peer) => one(p, `SELECT state, previous_state FROM review_states WHERE node_id = $1 AND actor_id = $2`, [note, p.owner.id]);
    expect(await progress(a)).toEqual(await progress(b));
    // review progress is the same after a second review on one of them
    await as(b, `UPDATE review_states SET previous_state = state, state = '{"due":"2026-12-09","reps":2}', updated_at = now() WHERE node_id = $1 AND actor_id = $2`, [note, b.owner.id]);
    await settle(a, b, "a second review");
    expect(await progress(a)).toEqual({ state: '{"due":"2026-12-09","reps":2}', previous_state: expect.any(String) });
    expect(await progress(a)).toEqual(await progress(b));
  }, 600_000);

  it("review_states: two rows of one card and person made under two ids (as before the derived id) keep the one made first on both nodes", async () => {
    const { a, b, note } = await pair();
    const [x, y] = [randomUUID(), randomUUID()];
    await as(a, `INSERT INTO review_states (id, workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, $4, 'learning')`, [x, a.ws, note, a.owner.id]);
    await as(b, `INSERT INTO review_states (id, workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, $4, 'review')`, [y, b.ws, note, b.owner.id]);
    const toA = await exchange(b, a);
    expect(toA.duplicateRows.map((d) => [d.table, d.kept, d.lost])).toEqual([["review_states", x, y]]);
    await settle(a, b, "one card, two ids");
    for (const p of [a, b]) expect(await one(p, `SELECT id::text FROM review_states WHERE node_id = $1`, [note])).toEqual({ id: x });
  }, 600_000);

  it("focus_sessions: a record ended on the other node reaches back; two records running at once (made on two nodes) both stay on both, and the later one is the running one", async () => {
    const { a, b, note } = await pair();
    const s1 = randomUUID();
    await as(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at) VALUES ($1, $2, $3, $4, now() - interval '20 minutes')`, [s1, a.ws, a.owner.id, note]);
    await exchange(a, b);
    await as(b, `UPDATE focus_sessions SET ended_at = now(), note = 'done on B', updated_at = now() WHERE id = $1`, [s1]);
    await settle(a, b, "a record ended on B");
    expect(await one(a, `SELECT note FROM focus_sessions WHERE id = $1`, [s1])).toEqual({ note: "done on B" });
    // the write path still refuses a second running record on one node
    const [r1, r2] = [randomUUID(), randomUUID()];
    await as(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at) VALUES ($1, $2, $3, now() - interval '5 minutes')`, [r1, a.ws, a.owner.id]);
    const second = await as(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at) VALUES ($1, $2, $3, now())`, [randomUUID(), a.ws, a.owner.id]).then(() => null, (e: { code?: string }) => e.code);
    expect(second).toBe("23505");
    await as(b, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at) VALUES ($1, $2, $3, now())`, [r2, b.ws, b.owner.id]);
    await settle(a, b, "two running records");
    for (const p of [a, b]) {
      expect(await one(p, `SELECT array_agg(id::text ORDER BY started_at) AS ids FROM focus_sessions WHERE actor_id = $1 AND ended_at IS NULL`, [p.owner.id])).toEqual({ ids: [r1, r2] });
      // what the day's view calls running (modules/tasks/focus.ts): the later one
      expect(await onNode(p.node, async () => (await focusOfDay(p.owner, {})).running?.id)).toBe(r2);
    }
  }, 600_000);

  // A60 (sync-stage1-remaining 2026-12-09; README「接上傳輸前必須完成」, PR #1992 round 2 point 5): the same person began a focus record on each device.
  // Decision 4.4 (rules/focus.ts): both stay, the earlier one counts as ended when the later one began. The day's list, a new start, ending either one and the
  // line written into the day's note all follow that view.
  it("focus_sessions: two records one person began on two devices read, end and start again by decision 4.4 (the earlier ends where the later began)", async () => {
    const { a, b } = await pair();
    const [r1, r2] = [randomUUID(), randomUUID()];
    const start = (p: Peer, id: string, minutesAgo: number) => onNode(p.node, () => startFocus(p.owner, { id, started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() }));
    const first = await start(a, r1, 40), second = await start(b, r2, 15);
    await settle(a, b, "two running records");
    // The first record can belong to yesterday. Running is independent of the day requested.
    const firstDay = localDayId(new Date(first.started_at));
    for (const p of [a, b]) {
      const day = await onNode(p.node, () => focusOfDay(p.owner, { day: firstDay }));
      expect(day.running?.id, `${p.name}: running`).toBe(r2);
      expect(day.sessions.find((s) => s.id === r1)?.ended_at, `${p.name}: the earlier one in the day's list`).toBe(second.started_at);
    }
    // one is running (the later): a new start is refused as before
    expect(await onNode(a.node, () => startFocus(a.owner, {}).then(() => null, (e: { error?: string }) => e.error))).toBe("focus_running");
    // B ends the earlier one with a sentence for the day's note: it ends where the later one began, not now
    const ended = await onNode(b.node, () => endFocus(b.owner, r1, { note: "讀完第三章", to_diary: true }));
    expect(ended.ended_at).toBe(second.started_at);
    // the length the end records (the event, and the line for the day's note is made from the same end): 25 minutes, not 40
    expect(await one(b, `SELECT payload->>'ended_at' AS ended_at FROM domain_events WHERE event_type = 'FOCUS_ENDED' AND target_id = $1`, [r1])).toEqual({ ended_at: second.started_at });
    expect(Date.parse(ended.ended_at!) - Date.parse(first.started_at)).toBeLessThan(26 * 60_000);
    // A ends the later one: the earlier one (still without an end on A) does not come back as running, and a new one can begin there (the API and the
    // trigger behind it, migration 298)
    await onNode(a.node, () => endFocus(a.owner, r2, {}));
    expect(await one(a, `SELECT ended_at FROM focus_sessions WHERE id = $1`, [r1])).toEqual({ ended_at: null });
    const afterA = await onNode(a.node, () => focusOfDay(a.owner, { day: firstDay }));
    expect(afterA.running).toBeNull();
    expect(afterA.sessions.find((s) => s.id === r1)?.ended_at).toBe(second.started_at);
    const next = await onNode(a.node, () => startFocus(a.owner, {}));
    expect((await onNode(a.node, () => focusOfDay(a.owner, {}))).running?.id).toBe(next.id);
    // control: while that one runs, a second start is still refused, by the API and by the trigger
    expect(await onNode(a.node, () => startFocus(a.owner, {}).then(() => null, (e: { error?: string }) => e.error))).toBe("focus_running");
    expect(await as(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at) VALUES ($1, $2, $3, now())`, [randomUUID(), a.ws, a.owner.id]).then(() => null, (e: { code?: string }) => e.code)).toBe("23505");
    // control: one record on one node still ends now when no end is sent
    const before = Date.now();
    const alone = await onNode(a.node, () => endFocus(a.owner, next.id, {}));
    expect(Date.parse(alone.ended_at!)).toBeGreaterThanOrEqual(before - 1_000);
    // B's end of the earlier one is its only write: it reaches A, no conflict, and nothing runs on either node
    await settle(a, b, "all ended");
    expect(await headsOf(a, "focus_sessions")).toBe(0);
    for (const p of [a, b]) {
      expect(await one(p, `SELECT ended_at, note FROM focus_sessions WHERE id = $1`, [r1]), p.name).toEqual({ ended_at: new Date(second.started_at), note: "讀完第三章" });
      expect((await onNode(p.node, () => focusOfDay(p.owner, {}))).running, p.name).toBeNull();
    }
  }, 600_000);

  it("focus_sessions: a record the view shows ended (4.4) has an end a person can move, as any ended record", async () => {
    const { a, b } = await pair();
    const [r1, r2] = [randomUUID(), randomUUID()];
    await onNode(a.node, () => startFocus(a.owner, { id: r1, started_at: new Date(Date.now() - 40 * 60_000).toISOString() }));
    const second = await onNode(b.node, () => startFocus(b.owner, { id: r2, started_at: new Date(Date.now() - 15 * 60_000).toISOString() }));
    await settle(a, b, "two running records");
    const earlier = new Date(Date.parse(second.started_at) - 5 * 60_000).toISOString();
    // an end moved past where the next record began stays there
    const past = new Date(Date.parse(second.started_at) + 5 * 60_000).toISOString();
    expect(await onNode(a.node, () => editFocus(a.owner, r1, { ended_at: past }).then((x) => x.ended_at))).toBe(second.started_at);
    expect(await onNode(a.node, () => editFocus(a.owner, r1, { ended_at: earlier }).then((x) => x.ended_at, (e: { error?: string }) => e.error))).toBe(earlier);
    // control: the record still running in the view has no end to move
    expect(await onNode(a.node, () => editFocus(a.owner, r2, { ended_at: earlier }).then(() => null, (e: { error?: string }) => e.error))).toBe("focus_still_running");
    await settle(a, b, "the earlier one's end moved");
  }, 600_000);

  it("block_link_bindings: a link bound on one node names the same paragraph on the other; one link text bound to two paragraphs on two nodes ends the same on both, the other a head", async () => {
    const { a, b, note } = await pair();
    await as(a, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'first words', 'anc-a')`, [a.ws, note]);
    await exchange(a, b);
    expect(await one(b, `SELECT anchor_id FROM block_link_bindings WHERE note_id = $1 AND link_text = 'first words'`, [note])).toEqual({ anchor_id: "anc-a" });
    await as(a, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'other words', 'anc-x')`, [a.ws, note]);
    await as(b, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'other words', 'anc-y')`, [b.ws, note]);
    await settle(a, b, "one link text, two paragraphs");
    const bound = (p: Peer) => one(p, `SELECT anchor_id FROM block_link_bindings WHERE note_id = $1 AND link_text = 'other words'`, [note]);
    expect(await bound(a)).toEqual(await bound(b));
    expect((await headsOf(a, "block_link_bindings"))).toBeGreaterThan(0);
  }, 600_000);

  it("actors (migration 237): an AI operator made on the centre after the device joined reaches the device with its membership row; a rename follows it", async () => {
    const { a, b } = await pair();
    const ai = randomUUID();
    await as(a, `INSERT INTO actors (id, workspace_id, name, type, write_mode) VALUES ($1, $2, 'Reviewer AI', 'agent', 'suggest')`, [ai, a.ws]);
    await as(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'suggest')`, [a.space, ai]);
    const report = await exchange(a, b);
    expect(report.hanging).toEqual([]);
    expect(await one(b, `SELECT name, type, write_mode FROM actors WHERE id = $1`, [ai])).toEqual({ name: "Reviewer AI", type: "agent", write_mode: "suggest" });
    expect(await one(b, `SELECT permission FROM space_members WHERE space_id = $1 AND actor_id = $2`, [b.space, ai])).toEqual({ permission: "suggest" });
    await as(a, `UPDATE actors SET name = 'Careful AI', write_mode = 'apply' WHERE id = $1`, [ai]);
    await settle(a, b, "an AI operator renamed on the centre");
    expect(await one(b, `SELECT name, write_mode FROM actors WHERE id = $1`, [ai])).toEqual({ name: "Careful AI", write_mode: "apply" });
  }, 600_000);

  it("actors: on a device (a node that joined from another) making, renaming or removing a person or an AI operator is refused and nothing is written; a temporary session and the sign-in link are its own", async () => {
    const { a, b } = await pair();
    const ai = randomUUID();
    const refusal = (sql: string, params: unknown[]) => as(b, sql, params).then(() => null, (e: { code?: string }) => e.code ?? String(e));
    expect(await refusal(`INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Made on the device', 'agent')`, [ai, b.ws])).toBe("actors_on_main_server");
    expect(await one(b, `SELECT count(*)::int AS n FROM actors WHERE id = $1`, [ai])).toEqual({ n: 0 });
    expect(await refusal(`UPDATE actors SET name = 'Renamed on the device' WHERE id = $1`, [b.owner.id])).toBe("actors_on_main_server");
    expect(await one(b, `SELECT name FROM actors WHERE id = $1`, [b.owner.id])).toEqual({ name: "Owner" });
    // what is this node's own is not refused: the sign-in link of the person, and a temporary session opened here
    expect(await refusal(`UPDATE actors SET external_id = 'local-login' WHERE id = $1`, [b.owner.id])).toBeNull();
    expect(await refusal(`INSERT INTO actors (id, workspace_id, name, type) VALUES (gen_random_uuid(), $1, 'Guest', 'session')`, [b.ws])).toBeNull();
    // the centre itself never joined: it may
    expect(await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Made on the centre', 'agent')`, [ai, a.ws])).toBe(1);
    // and the session made on the device never leaves it
    const toA = await bundleFor(b, a);
    expect(rowsOf(toA, "actors").map((r) => r.values?.type)).not.toContain("session");
  }, 600_000);

  // the owner's decision of 2026-11-23 (PR #1992, round 1, point 6): an accepted suggestion stays accepted. Its text is in the note (the acceptance's body write, which
  // travels as any body does, once); a rejection made on another node without seeing the acceptance does not turn it back, whichever came first.
  for (const order of ["accepted, then rejected elsewhere", "rejected, then accepted elsewhere"] as const) {
    it(`ai_edit_suggestion_items: ${order}: accepted on both nodes, with the acceptance's author and time, and the accepted text once in the note`, async () => {
      const { a, b, note, agent } = await pair();
      const sug = randomUUID(), item = randomUUID();
      await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', 'h5')`, [sug, a.ws, a.space, note, agent]);
      await as(a, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $2, 0, 'replace', 'a line', 'a better line')`, [item, sug]);
      await exchange(a, b);
      const [accepter, rejecter] = order.startsWith("accepted") ? [a, b] : [b, a];
      if (rejecter === a) await as(a, `UPDATE ai_edit_suggestion_items SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`, [item, a.owner.id]);
      // the acceptance: the item and, as the write path does, the note's text with the change in it
      await as(accepter, `UPDATE ai_edit_suggestion_items SET status = 'accepted', decided_by = $2, decided_at = now() WHERE id = $1`, [item, accepter.owner.id]);
      await onNode(accepter.node, () => accepter.call("PATCH", `/api/nodes/${note}`, { markdown: "a better line" }));
      if (rejecter === b) await as(b, `UPDATE ai_edit_suggestion_items SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`, [item, b.owner.id]);
      await settle(a, b, order);
      const accepted = await one<{ at: string }>(accepter, `SELECT decided_at::text AS at FROM ai_edit_suggestion_items WHERE id = $1`, [item]);
      for (const p of [a, b]) {
        expect(await one(p, `SELECT status, decided_by::text AS by, decided_at::text AS at FROM ai_edit_suggestion_items WHERE id = $1`, [item]), p.name).toEqual({ status: "accepted", by: accepter.owner.id, at: accepted!.at });
        expect(await one(p, `SELECT markdown FROM content_nodes WHERE id = $1`, [note]), p.name).toEqual({ markdown: "a better line" });
      }
    }, 600_000);
  }

  // review of PR #1992, round 2, point 8: the foreign key that empties the shown decided_by when its actor goes is no write of the decision
  it("ai_edit_suggestion_items: the actor who decided an item is deleted on the main server: the shown decision names no one, the written one keeps the id, no decision is stamped for it", async () => {
    const { a, b, note, agent } = await pair();
    const sug = randomUUID(), item = randomUUID(), decider = randomUUID();
    await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', 'h6')`, [sug, a.ws, a.space, note, agent]);
    await as(a, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $2, 0, 'replace', 'a line', 'another line')`, [item, sug]);
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Decider', 'agent')`, [decider, a.ws]);
    await as(a, `UPDATE ai_edit_suggestion_items SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`, [item, decider]);
    await exchange(a, b);
    const decision = (p: Peer) => one<{ origin: string; seq: string }>(p, `SELECT origin, seq::text AS seq FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'ai_edit_suggestion_items' AND row_key = $2 AND field = 'decision'`, [p.ws, item]);
    const stamped = await decision(a);
    await as(a, `DELETE FROM actors WHERE id = $1`, [decider]);
    expect(await decision(a)).toEqual(stamped);
    await settle(a, b, "the decider deleted");
    for (const p of [a, b]) {
      expect(await one(p, `SELECT status, decided_by, written_status, written_decided_by::text AS w FROM ai_edit_suggestion_items WHERE id = $1`, [item]), p.name)
        .toEqual({ status: "rejected", decided_by: null, written_status: "rejected", w: decider });
      expect(await decision(p), p.name).toEqual(stamped);
    }
  }, 600_000);

  // a merge works out every table before it writes any: a note deleted for good by the bundle takes this node's progress on it (the foreign key) while the review's
  // merge still holds the row it read before. The row is gone here, so its grade follows its `*` as on the node that never made it, and both hold the same stamps
  it("review_states: a card B graded and deleted for good while A graded it twice, bundles crossed in one round: the same stamps on both", async () => {
    const { a, b } = await pair();
    const card = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { title: `Card ${randomUUID().slice(0, 6)}`, markdown: "x", space_id: a.space })).id as string);
    await exchange(a, b);
    const grade = (p: Peer, by: string) => as(p, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, $4)
      ON CONFLICT (node_id, actor_id) DO UPDATE SET previous_state = review_states.state, state = EXCLUDED.state, updated_at = now()`, [p.ws, card, p.owner.id, JSON.stringify({ by })]);
    await grade(b, "B");
    await onNode(b.node, async () => {
      await b.call("DELETE", `/api/nodes/${card}`);
      const preview = await b.call("GET", `/api/nodes/${card}/purge-preview`);
      await b.call("POST", `/api/nodes/${card}/purge`, { expected_ids: (preview.ids ?? [card]) as string[] });
    });
    await new Promise((r) => setTimeout(r, 5)); // A's grades are later than B's deletion
    await grade(a, "A"); await grade(a, "A again");
    const [ab, ba] = [await bundleFor(a, b), await bundleFor(b, a)];
    await take(b, ab); await take(a, ba);
    expect(await one(a, `SELECT count(*)::int AS n FROM review_states WHERE node_id = $1`, [card])).toEqual({ n: 0 });
    await expectSame(a, b, "crossed");
  }, 600_000);

  // a row out of the reader's scope is withheld with its stamps (spine/stampedBundle.ts: `upTo` stops below it), whatever its key: a review card's id is derived from
  // its card and person, so the key names no note, and "the same stamps in the owner's scope" leaves out the stamps of every row the owner's scope leaves out
  // (helpers/stampedWorld.ts outOfScopeIds). Found by stampedBundle "either order of delivery…" in one order of its file: the random writes graded a note of a
  // space only another person is in.
  it("review_states: a card on a note of a space the owner cannot read is withheld from the owner's bundle, and both nodes hold the same in the owner's scope", async () => {
    const { a, b } = await pair();
    const secret = (await one<{ id: string }>(a, `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = 'Friend only'`, [a.ws]))!.id;
    await as(a, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"by":"A"}')`, [a.ws, secret, a.owner.id]);
    const bundle = await bundleFor(a, b);
    expect(rowsOf(bundle, "review_states")).toEqual([]);
    await take(b, bundle);
    expect(await one(b, `SELECT count(*)::int AS n FROM review_states WHERE node_id = $1`, [secret])).toEqual({ n: 0 });
    await expectSame(a, b, "a card the owner cannot read");
  }, 600_000);

  it("review_states: a card graded on both nodes keeps the later grade's schedule on both; the other grade is kept as a head, not in the schedule (one unit, the later write wins)", async () => {
    const { a, b, note } = await pair();
    await as(a, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"due":"2026-12-01","by":"A"}')`, [a.ws, note, a.owner.id]);
    await as(b, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"due":"2026-11-29","by":"B"}')`, [b.ws, note, b.owner.id]);
    await settle(a, b, "two grades");
    for (const p of [a, b]) expect(await one(p, `SELECT state FROM review_states WHERE node_id = $1`, [note])).toEqual({ state: '{"due":"2026-11-29","by":"B"}' });
    // A's grade: a head of the row's progress, with its value, on both nodes (the row's creation is a head too: two nodes made it)
    for (const p of [a, b]) expect(await one(p, `SELECT count(*)::int AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'review_states' AND field = 'progress' AND (value::jsonb ->> 'state') = '{"due":"2026-12-01","by":"A"}'`, [p.ws])).toEqual({ n: 1 });
  }, 600_000);

  // review of PR #1992, round 2, point 7: a temporary session's own rows (a preference, a review, a focus record) are never stamped, so no bundle names its actor id
  // (the trust line, second layer); the session's rows stay on the node it lives on
  it("a temporary session's own rows (a preference, a review, a focus record) on a device: never stamped, and no bundle names the session's id", async () => {
    const { a, b, note } = await pair();
    const session = randomUUID();
    await as(b, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Guest', 'session')`, [session, b.ws]);
    await as(b, `INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, 'theme', '"dark"'::jsonb)`, [session]);
    await as(b, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{}')`, [b.ws, note, session]);
    await as(b, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at, ended_at) VALUES (gen_random_uuid(), $1, $2, now() - interval '1 hour', now())`, [b.ws, session]);
    // changed and removed too: still nothing (no tombstone)
    await as(b, `UPDATE actor_prefs SET value = '"light"'::jsonb WHERE actor_id = $1`, [session]);
    await as(b, `UPDATE review_states SET state = '{"due":"2026-12-01"}' WHERE actor_id = $1`, [session]);
    await as(b, `DELETE FROM focus_sessions WHERE actor_id = $1`, [session]);
    // control: the owner's own rows of the same tables are stamped
    await as(b, `INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, 'theme', '"dark"'::jsonb) ON CONFLICT (actor_id, key) DO UPDATE SET value = '"dark"'::jsonb`, [b.owner.id]);
    const rowKeys = await onNode(b.node, async () => (await q<{ id: string }>(`SELECT id::text FROM review_states WHERE actor_id = $1`, [session])).rows.map((r) => r.id));
    expect(rowKeys).toHaveLength(1);
    const stampsOfSession = await one<{ n: number }>(b, `SELECT count(*)::int AS n FROM sync_stamps WHERE workspace_id = $1 AND table_name IN ('actor_prefs', 'review_states', 'focus_sessions')
      AND (row_key LIKE $2 || '/%' OR row_key = ANY($3::text[]))`, [b.ws, session, rowKeys]);
    expect(stampsOfSession).toEqual({ n: 0 });
    expect(await stampedField(b, "actor_prefs", `${b.owner.id}/theme`, "*")).toBeDefined();
    const bundle = await bundleFor(b, a);
    const withoutAuthors = JSON.stringify(bundle, (key, v) => (key === "author" ? undefined : v));
    expect(withoutAuthors).not.toContain(session);
    expect(withoutAuthors).not.toContain(rowKeys[0]!);
    await take(a, bundle);
    expect(await one(a, `SELECT count(*)::int AS n FROM actor_prefs WHERE actor_id = $1`, [session])).toEqual({ n: 0 });
  }, 600_000);

  // review of PR #1992, round 1, point 2: a bundle brings a person or an AI operator only as the main server wrote it, and only an AI operator is made by one.
  // Each refusal is the RECEIVER's (the bundle is changed or made elsewhere on purpose), the whole bundle, with nothing written.
  const unchangedRefusal = async (to: Peer, bundle: ChangeBundle) => {
    const before = await peerStateOf(to);
    const refused = await refusalOf(to, bundle);
    expect(JSON.stringify(await peerStateOf(to))).toBe(JSON.stringify(before));
    return refused?.code;
  };
  it("actors, received: the main server refuses an AI operator a device wrote (bundle_actors_not_from_centre), and nothing is written", async () => {
    const { a, b } = await pair();
    const ai = randomUUID();
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Made on the centre', 'agent')`, [ai, a.ws]);
    const made = await bundleFor(a, b);
    await take(b, made);
    // a device that wrote one anyway (as a device whose refusal, actors_written_on_the_centre, is gone would): its next bundle carries the operator's row as the
    // device's own write, under the number of the device's write that bundle carries (a note); the bundle is changed in flight, the device itself is not
    await onNode(b.node, () => b.call("POST", "/api/nodes", { title: `Device ${randomUUID().slice(0, 6)}`, markdown: "x", space_id: b.space }));
    const bundle = await bundleFor(b, a);
    const own = rowsOf(bundle, "content_nodes").flatMap((r) => r.stamps).find((st) => st.field === "*")!;
    const row = structuredClone(rowsOf(made, "actors").find((r) => r.stamps[0]!.rowKey === ai)!);
    for (const st of row.stamps) Object.assign(st, { origin: own.origin, seq: own.seq, wall: own.wall, counter: own.counter, author: own.author, device: own.device });
    row.values.name = "Made on the device";
    bundle.items.push(row);
    // that write's count of parts (migration 260) says the operator's stamps too, so the door's count is not what refuses it (A holds nothing of that write yet)
    const ofIt = bundle.items.flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp])).flatMap((x) => [x, ...x.heads]).filter((w) => w.origin === own.origin && w.seq === own.seq);
    for (const w of ofIt) w.parts = ofIt.length;
    expect(await unchangedRefusal(a, bundle)).toBe("bundle_actors_not_from_centre");
  }, 600_000);
  // review of PR #1992, round 3, point 3: a row's sign-in link is the node's own (dbUnits.ts `ownColumns`): a creation that wins over the one this node holds (the row
  // deleted and made again with the same id on the main server) brings the operator's other columns, never an empty link over the one this node set
  it("actors, received: a creation that wins over the row this node holds keeps this node's sign-in link (the bundle carries none)", async () => {
    const { a, b } = await pair();
    const ai = randomUUID();
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'First AI', 'agent')`, [ai, a.ws]);
    await exchange(a, b);
    await as(b, `UPDATE actors SET external_id = 'link-on-b' WHERE id = $1`, [ai]); // the device's own column (actors_written_on_the_centre lets it)
    await as(a, `DELETE FROM actors WHERE id = $1`, [ai]);
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Made again', 'agent')`, [ai, a.ws]);
    const bundle = await bundleFor(a, b);
    expect(rowsOf(bundle, "actors").find((r) => r.stamps[0]!.rowKey === ai)?.values.external_id ?? null).toBeNull();
    await take(b, bundle);
    expect(await one(b, `SELECT name, external_id FROM actors WHERE id = $1`, [ai])).toEqual({ name: "Made again", external_id: "link-on-b" });
    // (the product sets a sign-in link on people only, whose link a snapshot or bundle never carries; an AI's would travel back and the main server would refuse it:
    // the device's link is taken off again so the two nodes end as one)
    await as(b, `UPDATE actors SET external_id = NULL WHERE id = $1`, [ai]);
  }, 600_000);

  // review of PR #1992, round 3, point 6: a person removed on the main server through the product's route (removeActor: their personal space is orphaned first, then
  // the row goes and its memberships with it). The tombstones of the person's memberships of spaces the device's owner cannot read (the person's personal space, a
  // space only they were in) are withheld from the device by their key, by a bundle and by the snapshot it joined from alike (snapshotTables.ts goneOutOfScopeSql), and
  // a deleted row's JSON keys go with its delete on every node (migration 291): both nodes end the same (README 接上傳輸前必須完成, 「中心刪掉一個人」).
  it("actors, removed: a person the device holds, removed on the main server by DELETE /api/actors/:id: both nodes end the same", async () => {
    const { a, b } = await pair();
    const friend = (await one<{ id: string }>(a, `SELECT id::text FROM actors WHERE workspace_id = $1 AND type = 'human' AND name = 'Friend'`, [a.ws]))!.id;
    expect(await one(b, `SELECT count(*)::int AS n FROM actors WHERE id = $1`, [friend])).toEqual({ n: 1 });
    await onNode(a.node, () => removeActor(a.owner, friend)); // what DELETE /api/actors/:id runs (routes/actors.ts)
    expect(await one(a, `SELECT count(*)::int AS n FROM actors WHERE id = $1`, [friend])).toEqual({ n: 0 });
    await settle(a, b, "a person removed on the main server");
    expect(await one(b, `SELECT count(*)::int AS n FROM actors WHERE id = $1`, [friend])).toEqual({ n: 0 });
  }, 600_000);

  // review of PR #1992, round 2, point 1: the main server restored from a backup takes a new id (scripts/lib/renewNodeId.sql); what it wrote before is its old id's,
  // and a device's full resend brings those writes back. They are the main server's own: taken, not refused for ever.
  it("actors, received: the main server, renewed after a restore, takes a device's full resend that carries a rename it wrote under its old id", async () => {
    const { a, b } = await pair();
    const ai = randomUUID();
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Reviewer AI', 'agent')`, [ai, a.ws]);
    await as(a, `UPDATE actors SET name = 'Renamed before the restore' WHERE id = $1`, [ai]);
    await exchange(a, b);
    const old = await nodeIdOf(a);
    await onNode(a.node, () => q(`SELECT * FROM sync_renew_node_id()`));
    expect(await nodeIdOf(a)).not.toBe(old);
    await admit(b, a); // the device pairs with the main server's new id
    // the full resend carries the operator's row and its rename, stamped by the old id (refused whole before: bundle_actors_not_from_centre)
    expect((await resendAll(b, a)).rejected).toEqual([]);
    expect(await one(a, `SELECT name FROM actors WHERE id = $1`, [ai])).toEqual({ name: "Renamed before the restore" });
    expect(await stampedField(a, "actors", ai, "name")).toEqual({ origin: old });
  }, 600_000);
  it("actors, received: a device refuses a person, an AI operator with a sign-in link, a temporary session, and a change of an actor's kind (bundle_actor_not_allowed); nothing is written", async () => {
    // (a person really made on the centre is refused the same way, by every bundle that carries it until the device holds the row: the device then takes nothing more
    // from the centre; README 接上傳輸前必須完成, A2 must keep such a device from exchanging. Here the bundle is changed in flight, so the two nodes stay one.)
    const { a, b } = await pair();
    const ai = randomUUID();
    await as(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Linked AI', 'agent')`, [ai, a.ws]);
    for (const [why, spoil] of [
      ["a sign-in link", (r: Row) => { r.values.external_id = "someone@elsewhere"; }],
      ["a temporary session", (r: Row) => { r.values.type = "session"; }],
      ["a person", (r: Row) => { r.values.type = "human"; }],
    ] as const) {
      const bundle = await bundleFor(a, b);
      const row = rowsOf(bundle, "actors").find((r) => r.stamps[0]!.rowKey === ai)!;
      spoil(row);
      expect(await unchangedRefusal(b, bundle), why).toBe("bundle_actor_not_allowed");
    }
    // the operator as written arrives; a later rename carries the row whole, and one that says it is a person now is refused
    await exchange(a, b);
    await as(a, `UPDATE actors SET name = 'Renamed AI' WHERE id = $1`, [ai]);
    const rename = await bundleFor(a, b);
    rowsOf(rename, "actors").find((r) => r.stamps[0]!.rowKey === ai)!.values.type = "human";
    expect(await unchangedRefusal(b, rename)).toBe("bundle_actor_not_allowed");
  }, 600_000);

  // received check: one value of a real bundle changed between the sender and the receiver; refused whole, nothing written
  /** A unit's text as the database writes it (jsonb's own text: keys by length, ", " and ": "), so the only thing wrong with a spoiled value is the value. */
  const jsonbText = (p: Peer, v: unknown) => one<{ t: string }>(p, `SELECT $1::jsonb::text AS t`, [JSON.stringify(v)]).then((r) => r!.t);
  /** Change one column of a unit's composite text (and the carried value of a new row with it). */
  const spoilComposite = async (p: Peer, r: Row, field: string, column: string, value: unknown) => {
    const t = JSON.parse(String(r.texts[field])) as Record<string, unknown>;
    t[column] = value;
    r.texts[field] = await jsonbText(p, t);
    r.values[column] = value;
  };
  const SPOILED: Array<{ table: string; write: (a: Peer, ctx: { note: string; agent: string }) => Promise<unknown>; spoil: (a: Peer, r: Row) => Promise<void>; says: string }> = [
    { table: "actor_prefs", says: "a preference longer than any a writer stores",
      write: (a) => as(a, `INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, 'theme', '"dark"'::jsonb) ON CONFLICT (actor_id, key) DO UPDATE SET value = '"light"'::jsonb`, [a.owner.id]),
      spoil: (a, r) => spoilComposite(a, r, "value", "value", "x".repeat(1_000_001)) },
    { table: "review_states", says: "a review state that is not text",
      write: (a, c) => as(a, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{}')`, [a.ws, c.note, a.owner.id]),
      spoil: (a, r) => spoilComposite(a, r, "progress", "state", 7) },
    { table: "focus_sessions", says: "(focus_sessions: ",
      write: (a) => as(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, started_at, ended_at) VALUES (gen_random_uuid(), $1, $2, now() - interval '1 hour', now())`, [a.ws, a.owner.id]),
      spoil: (a, r) => spoilComposite(a, r, "session", "note", "n".repeat(501)) },
    { table: "ai_edit_suggestion_items", says: "(ai_edit_suggestion_items: ",
      write: async (a, c) => { const s = randomUUID(); await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', 'h3')`, [s, a.ws, a.space, c.note, c.agent]);
        return as(a, `INSERT INTO ai_edit_suggestion_items (suggestion_id, seq, kind, base_text, new_text) VALUES ($1, 0, 'replace', 'a line', 'b')`, [s]); },
      spoil: (a, r) => spoilComposite(a, r, "decision", "written_status", "maybe") },
    ...([["a slug that is the name a note holds only while slugs are given", "~not-a-slug"], ["a slug longer than any a writer stores", "x".repeat(100_001)], ["a note without a slug", null]] as const)
      .map(([says, slug]) => ({ table: "content_nodes", says,
        write: (a: Peer) => onNode(a.node, () => a.call("POST", "/api/nodes", { title: `Named ${randomUUID().slice(0, 6)}`, markdown: "x", space_id: a.space })),
        spoil: async (_a: Peer, r: Row) => { r.texts.slug = slug; r.values.written_slug = slug; } })),
    { table: "ai_edit_suggestions", says: "a suggestion's copy of its note longer than any note",
      write: (a, c) => as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'a line', 'T', 'h4')`, [a.ws, a.space, c.note, c.agent]),
      spoil: async (_a, r) => { r.values.base_markdown = "m".repeat(16_000_001); } },
    // review of PR #1992, round 2, point 3: an item's two texts are bounded as the suggestion's copy of its note is
    ...([["base_text", "a suggestion's text to replace longer than any note"], ["new_text", "a suggestion's new text longer than any note"]] as const).map(([column, says]) => ({ table: "ai_edit_suggestion_items", says,
      write: async (a: Peer, c: { note: string; agent: string }) => { const s = randomUUID(); await as(a, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ($1, $2, $3, $4, $5, 'a line', 'T', $6)`, [s, a.ws, a.space, c.note, c.agent, `h5-${column}`]);
        return as(a, `INSERT INTO ai_edit_suggestion_items (suggestion_id, seq, kind, base_text, new_text) VALUES ($1, 0, 'replace', 'a line', 'b')`, [s]); },
      spoil: async (_a: Peer, r: Row) => { r.values[column] = "t".repeat(16_000_001); } })),
    { table: "block_link_bindings", says: "(block_link_bindings: ",
      write: (a, c) => as(a, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'spoiled', 'anc-s')`, [a.ws, c.note]),
      spoil: async (_a, r) => { r.texts.anchor = "not an anchor id!"; r.values.anchor_id = "not an anchor id!"; } },
  ];
  for (const c of SPOILED) {
    it(`${c.table}: a received value no writer makes (${c.says.slice(0, 60)}) is refused whole (bundle_malformed) and nothing of the bundle is written`, async () => {
      const { a, b, note, agent } = await pair();
      await c.write(a, { note, agent });
      const bundle = await bundleFor(a, b);
      const rows = rowsOf(bundle, c.table);
      expect(rows.length, c.table).toBeGreaterThan(0);
      await c.spoil(a, rows[rows.length - 1]!);
      const before = await peerStateOf(b);
      const refused = await refusalOf(b, bundle);
      expect(refused?.code, c.table).toBe("bundle_malformed");
      expect(refused?.message, c.table).toContain(c.says);
      // the column's own CHECK, as this database holds it (checkReceived columnProblems), names what is wrong
      if (c.says.startsWith("(")) expect(refused?.message, c.table).toMatch(/check|CHECK|constraint|hold/);
      expect(JSON.stringify(await peerStateOf(b))).toBe(JSON.stringify(before));
    }, 600_000);
  }
});
