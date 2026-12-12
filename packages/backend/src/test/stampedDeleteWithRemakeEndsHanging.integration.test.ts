// A permanent delete that reaches a node TOGETHER WITH the note made again under its id still ends, there, what of the rows hanging on the note it held
// (stepwise seeds 901172 and 65186, a card). The model: a write is ended when its generation is dead and that generation's deletes held it (store.ts,
// life.ts header), whatever generation the note is in afterwards. B gives N a card and sends it to C. A deletes N for good, not having seen the card, and sends
// that to C: A's delete had not held the card, so C keeps it as N's rescue, values and all, on stamps only. B deletes N for good itself, holding its own card, and
// makes N again (a second generation). When B's delete reaches C, C's merge ends the card, as on A and B, which never keep it: before, a note this node does not
// hold, whose delete the bundle brings with a creation of a later generation, was not judged again (dbRows.ts notesGoingHere), and C alone kept the card.
// Both orders: C takes B's bundle while it holds no N, and after A made N again too and C took that first (it holds N, alive in the second generation).
// When C holds N alive in the second generation, a value C gave that generation (an attribute), or a tag it put on and took off there (its record), is no row
// of the dead generation: taking B's delete leaves it as it is (not reported as gone with its note, no event of it). A card C puts on the second generation under
// the same key as B's first-generation card is one row whose heads keep B's card as the rescue: B's delete ends those first-generation cells and leaves C's card.
// Control: without B's own delete (B never deletes N; the bundle brings no delete that held the card), the card is N's rescue on every node.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, expectSame, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const N = "c8c8c8c8-0000-4c8c-8c8c-c8c8c8c8c8c8";
const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
const makeN = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: N, title, markdown: title, space_id: p.space }));
/** The stamps a node holds of N's card (any generation). */
const cardStamps = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_positions' AND row_key LIKE $2 || '/%')
         + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_positions' AND row_key LIKE $2 || '/%'))::text AS n`, [p.ws, N])).rows[0]!.n));

/** The stamps and heads a node holds of a row, as text (to say it did not change). */
const rowStamps = (p: Peer, table: string, like: string) => onNode(p.node, async () => JSON.stringify((await q(
  `SELECT 's' AS w, field, origin, seq::text, deleted, gen, saw, meta, kept_value FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key LIKE $3
   UNION ALL SELECT 'h', field, origin, seq::text, deleted, gen, saw, NULL, NULL FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key LIKE $3 ORDER BY 1, 2, 3, 4`, [p.ws, table, like])).rows));
/** The stamps and heads of N's card that are of the first generation, wherever a node keeps them. */
const firstGenCard = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_positions' AND row_key LIKE $2 || '/%' AND gen = 1)
         + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_positions' AND row_key LIKE $2 || '/%' AND gen = 1))::text AS n`, [p.ws, N])).rows[0]!.n));

describe.skipIf(!isTestDatabase())("a delete that comes with the note made again still ends what it held of the rows on the note", () => {
  for (const [bDeletes, cHoldsRemade] of [[true, false], [true, true], [false, false]] as const) {
    it(!bDeletes ? "control: B never deletes N; the card A's delete had not held is N's rescue on all three"
      : `B's card, held by B's own delete, is gone on all three once that delete reaches C with B's N of the second generation${cHoldsRemade ? " (C already holds A's N of the second generation)" : " (C holds no N)"}`, async () => {
      const [a, b, c] = await threePeers(open);
      await makeN(a!, "N");
      await exchange(a!, b!); await exchange(a!, c!);
      await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 81, 222, $2)`, [N, b!.ws]));
      await exchange(b!, c!);
      await purge(a!, N);
      await exchange(a!, c!);
      expect(await cardStamps(c!), "C keeps B's card A's delete had not held (N's rescue)").toBeGreaterThan(0);
      if (bDeletes) { await purge(b!, N); await makeN(b!, "B again"); }
      if (cHoldsRemade) {
        await makeN(a!, "A again"); await exchange(a!, c!);
        await onNode(c!.node, () => c!.call("PUT", `/api/nodes/${N}/attributes/status`, { value: "C's value on the second generation" }));
      }
      const report = await exchange(b!, c!);
      if (cHoldsRemade) {
        const attr = (k: string) => k.startsWith(`${N}/`) && k.endsWith("/status");
        expect(report.hanging.filter((h) => h.table === "node_attributes" && attr(h.row)), "C reports no value of the live N as gone with it").toEqual([]);
        expect(report.events.filter((e) => e.address.table === "node_attributes" && attr(e.address.row)), "no event of C's value on the live N").toEqual([]);
        expect(await onNode(c!.node, async () => (await q(`SELECT 1 FROM node_attributes WHERE node_id = $1 AND key = 'status'`, [N])).rows.length), "C's value on the live N").toBe(1);
      }
      if (bDeletes) expect(await cardStamps(c!), "C, right after B's delete arrived").toBe(0);
      for (let r = 0; r < 2; r++) for (const [x, y] of [[a!, b!], [b!, c!], [c!, a!], [b!, a!], [c!, b!], [a!, c!]] as const) await exchange(x, y);
      for (const p of [a!, b!, c!]) expect(await cardStamps(p) > 0, `${p.name}: B's card kept`).toBe(!bDeletes);
      await expectSame(a!, b!, "A and B");
      await expectSame(a!, c!, "A and C");
    }, 600_000);
  }
  it("C holds N alive in the second generation with a tag it put on and took off there: the tag's record is no row of the dead generation and stays as it is", async () => {
    const [a, b, c] = await threePeers(open);
    await makeN(a!, "N");
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 81, 222, $2)`, [N, b!.ws]));
    await exchange(b!, c!);
    await purge(a!, N); await exchange(a!, c!);
    await purge(b!, N); await makeN(b!, "B again");
    await makeN(a!, "A again"); await exchange(a!, c!);
    const T = "c9c9c9c9-0000-4c9c-8c9c-c9c9c9c9c9c9";
    await onNode(c!.node, async () => { await c!.call("POST", "/api/tags", { id: T, name: "C tag" }); await c!.call("PUT", `/api/nodes/${N}/tags/${T}`); await c!.call("DELETE", `/api/nodes/${N}/tags/${T}`); });
    const before = await rowStamps(c!, "node_tags", `${N}/%`);
    expect(before, "C holds the record of its tag").not.toBe("[]");
    const report = await exchange(b!, c!);
    expect(report.hanging.filter((h) => h.table === "node_tags"), "no tag of the live N reported as gone with it").toEqual([]);
    expect(report.events.filter((e) => e.address.table === "node_tags"), "no event of the tag on the live N").toEqual([]);
    expect(await rowStamps(c!, "node_tags", `${N}/%`), "the tag's record on the live N").toBe(before);
    expect(await cardStamps(c!), "B's first-generation card ended on C").toBe(0);
    for (let r = 0; r < 2; r++) for (const [x, y] of [[a!, b!], [b!, c!], [c!, a!], [b!, a!], [c!, b!], [a!, c!]] as const) await exchange(x, y);
    await expectSame(a!, b!, "A and B");
    await expectSame(a!, c!, "A and C");
  }, 600_000);

  it("C puts a card of its own on the second generation of N, where B's first-generation card is the rescue: B's delete ends the first-generation writes on C too", async () => {
    const [a, b, c] = await threePeers(open);
    await makeN(a!, "N");
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 81, 222, $2)`, [N, b!.ws]));
    await exchange(b!, c!);
    await purge(a!, N); await exchange(a!, c!);
    await makeN(a!, "A again"); await exchange(a!, c!);
    // the same row key, in the second generation: one row, whose heads keep the first generation's rescue beside it
    await onNode(c!.node, () => writeAsOwner(c!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 5, 6, $2)`, [N, c!.ws]));
    expect(await firstGenCard(c!), "C keeps B's first-generation card beside its own").toBeGreaterThan(0);
    await purge(b!, N); await makeN(b!, "B again");
    await exchange(b!, c!);
    expect(await firstGenCard(c!), "C, right after B's delete arrived").toBe(0);
    for (let r = 0; r < 2; r++) for (const [x, y] of [[a!, b!], [b!, c!], [c!, a!], [b!, a!], [c!, b!], [a!, c!]] as const) await exchange(x, y);
    for (const p of [a!, b!, c!]) expect(await firstGenCard(p), `${p.name}: B's first-generation card`).toBe(0);
    expect(await onNode(c!.node, async () => (await q(`SELECT 1 FROM node_positions WHERE node_id = $1`, [N])).rows.length), "C's own card").toBe(1);
    await expectSame(a!, b!, "A and B");
    await expectSame(a!, c!, "A and C");
  }, 600_000);

  // A set-aside (「不要了」) is made only on a dead note, but it can reach a node where the note is alive again: it names the cells of the generation it set aside,
  // and every node that holds it ends those cells (life.ts isEnded; rows.ts nowOf for a hanging row), whatever generation the note is in there afterwards.
  it("C sets B's first-generation card aside while B already holds N again: once the set-aside reaches B, B ends the card too, and B's live N keeps its own values", async () => {
    const [a, b, c] = await threePeers(open);
    await makeN(a!, "N");
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 81, 222, $2)`, [N, b!.ws]));
    await exchange(b!, c!);
    await purge(a!, N);
    await exchange(a!, c!); await exchange(a!, b!);
    for (const p of [b!, c!]) expect(await cardStamps(p), `${p.name} keeps B's card A's delete had not held (N's rescue)`).toBeGreaterThan(0);
    await onNode(c!.node, () => c!.call("POST", `/api/history/rescues/${N}/dismiss`));
    expect(await cardStamps(c!), "C set the card aside").toBe(0);
    await makeN(b!, "B again");
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${N}/attributes/status`, { value: "B's value on the second generation" }));
    const report = await exchange(c!, b!);
    expect(await cardStamps(b!), "B, right after C's set-aside arrived").toBe(0);
    expect(report.hanging.filter((h) => h.table === "node_attributes"), "no value of the live N reported as gone with it").toEqual([]);
    expect(await onNode(b!.node, async () => (await q(`SELECT 1 FROM node_attributes WHERE node_id = $1 AND key = 'status'`, [N])).rows.length), "B's value on the live N").toBe(1);
    for (let r = 0; r < 2; r++) for (const [x, y] of [[a!, b!], [b!, c!], [c!, a!], [b!, a!], [c!, b!], [a!, c!]] as const) await exchange(x, y);
    for (const p of [a!, b!, c!]) expect(await cardStamps(p), `${p.name}: B's set-aside card`).toBe(0);
    await expectSame(a!, b!, "A and B");
    await expectSame(a!, c!, "A and C");
  }, 600_000);
});
