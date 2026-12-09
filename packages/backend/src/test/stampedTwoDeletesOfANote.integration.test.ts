// Two nodes delete the same note for good at the same time, and a row hangs on it that only one of the deletes had held (permanent-delete redesign §2.2 point 4:
// two deletes of one generation, their `seen` taken together; §2.4; the owner's Q10). A makes N, everyone gets it. A deletes N for good. C, not yet knowing,
// gives N a value (an attribute) and sends it to A: A's delete had not held it, so A keeps it as N's rescue, values and all, on stamps only (A never held the
// row). C then deletes N for good itself, holding its own value. C's delete reaches A through B. A write one delete of its generation held is ended: the value is
// gone on all three nodes, and they hold the same stamps. A node that holds a dead note's rows only as stamps judges them again by every delete of that note it
// takes, not only by the first (spine/stampedMerge/dbRows.ts notesGoingHere, rowsHangingOn). Control: the same without C's delete keeps the value on every node.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const N = "c7c7c7c7-0000-4c7c-8c7c-c7c7c7c7c7c7";
const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
/** The value C gave N, wherever a node keeps it (a stamp row's kept value or a head's value). */
const valueKept = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key LIKE $2 || '/%' AND kept_value ->> 'text' = 'C''s value')
         + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key LIKE $2 || '/%' AND value = 'C''s value'))::text AS n`,
  [p.ws, N])).rows[0]!.n));

describe.skipIf(!isTestDatabase())("two deletes of one note for good, a row on it only one of them held", () => {
  for (const cDeletes of [true, false]) {
    it(cDeletes
      ? "C's value, which A's delete had not held and C's own delete did, is gone on all three once C's delete reaches A; the same stamps on all three"
      : "control: without C's delete, C's value is N's rescue on all three", async () => {
      const [a, b, c] = await threePeers(open);
      await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: N, title: "N", markdown: "n", space_id: a!.space }));
      await exchange(a!, b!); await exchange(a!, c!);
      await purge(a!, N);
      await onNode(c!.node, () => c!.call("PUT", `/api/nodes/${N}/attributes/status`, { value: "C's value" }));
      await exchange(c!, a!);
      expect(await valueKept(a!), "A keeps C's value its delete had not held (N's rescue)").toBe(1);
      if (cDeletes) await purge(c!, N);
      await exchange(c!, b!);
      await exchange(b!, a!);
      for (let r = 0; r < 2; r++) for (const [x, y] of [[a!, b!], [b!, c!], [c!, a!], [b!, a!], [c!, b!], [a!, c!]] as const) await exchange(x, y);
      for (const p of [a!, b!, c!]) expect(await valueKept(p), `${p.name}: C's value`).toBe(cDeletes ? 0 : 1);
      await expectSame(a!, b!, "A and B");
      await expectSame(a!, c!, "A and C");
    }, 600_000);
  }
});
