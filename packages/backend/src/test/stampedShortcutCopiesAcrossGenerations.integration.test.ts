// A shortcut hangs on two notes, so its generation is the pair of theirs. One of its notes deleted for good and made again, the shortcut made again: the merge used to
// take the new creation to have replaced the one of the old pair, dropped that creation and kept its copies on the fields. The node's next package was refused
// whole ("one write says it wrote 1 parts and the package holds 2"), so nothing it wrote afterwards reached anyone.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { admit, exchange, manyPeers, peerOf, resendAll, rolesOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

describe.skipIf(!isTestDb)("a shortcut made again after one of its notes was: its node's packages are taken", () => {
  const open: RealNode[] = [];
  let peers: Peer[];
  afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

  const makeNote = (p: Peer, id: string, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id, title, markdown: "x", space_id: p.space }));
  /** The merge as it was wrong: B drops the creation of the earlier pair of generations of its shortcut and keeps its copies. */
  const storeAsTheOldMergeDid = (b: Peer) => onNode(b.node, async () => {
    const gone = await q(`DELETE FROM sync_stamp_heads h WHERE h.workspace_id = $1 AND h.table_name = 'note_pointers' AND h.field = '*' AND EXISTS (
      SELECT 1 FROM sync_stamps s WHERE s.workspace_id = h.workspace_id AND s.table_name = h.table_name AND s.row_key = h.row_key AND s.field = '*' AND s.gen_other IS DISTINCT FROM h.gen_other)`, [b.ws]);
    expect(gone.rowCount, "control: B held a creation of the earlier pair").toBe(1);
  });
  /** The copies `p` stores of a creation of a shortcut that it does not have. */
  const orphansOn = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
    `SELECT count(*) AS n FROM (SELECT workspace_id, table_name, row_key, field, origin, seq, saw, meta FROM sync_stamps
       UNION ALL SELECT workspace_id, table_name, row_key, field, origin, seq, saw, meta FROM sync_stamp_heads) c
     WHERE c.workspace_id = $1 AND c.table_name = 'note_pointers' AND c.field <> '*' AND c.saw = '{}'::jsonb AND c.meta IS NULL AND NOT EXISTS (
       SELECT 1 FROM (SELECT workspace_id, table_name, row_key, origin, seq FROM sync_stamps WHERE field = '*'
         UNION ALL SELECT workspace_id, table_name, row_key, origin, seq FROM sync_stamp_heads WHERE field = '*') s
       WHERE s.workspace_id = c.workspace_id AND s.table_name = c.table_name AND s.row_key = c.row_key AND s.origin = c.origin AND s.seq = c.seq)`, [p.ws])).rows[0]!.n));
  const deleteForGood = (p: Peer, id: string) => onNode(p.node, async () => {
    await p.call("DELETE", `/api/nodes/${id}`);
    await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: [id] });
  });
  /** A device that joins now from `from`'s snapshot; it and `from` take each other's packages. */
  const joinFrom = async (from: Peer): Promise<Peer> => {
    const node = await openNode("e");
    open.push(node);
    const roles = rolesOf(peers), owner = peers[0]!.owner;
    const world = { ws: roles.ws!, owner: { ...owner }, friend: { ...owner, id: roles.friend! }, spaceA: roles.spaceA!, spaceB: roles.spaceB!, secretSpace: roles.secretSpace!, secretNote: roles.secretNote! } as SourceWorld;
    await fillFrom(node, world, await capture(from.node, world, 12_000));
    const joined = peerOf("E", node, world);
    await admit(from, joined);
    await admit(joined, from);
    await onNode(node, () => setModulesOn(joined.ws, null));
    return joined;
  };
  /** `history`, then `beforeSettling` on B, then B writes a note and everyone exchanges with everyone. */
  const run = async (beforeSettling?: (b: Peer) => Promise<void>) => {
    const { ids, b } = await history();
    await beforeSettling?.(b);
    await settles(ids);
  };
  /**
   * B pins n under par. C, which has not seen that pin, deletes n for good, makes it again and pins it under par; B takes that, removes the pin and pins again;
   * C removes its pin, B takes that too and pins once more. Returns the two notes, B and how a node pins.
   */
  const history = async () => {
    const [, b, c] = peers as [Peer, Peer, Peer];
    const ids = { n: randomUUID(), par: randomUUID() };
    await makeNote(b, ids.n, "n");
    await makeNote(b, ids.par, "par");
    for (const p of peers) if (p !== b) await exchange(b, p);
    const pin = (p: Peer) => onNode(p.node, () => p.call("POST", "/api/pointers", { target_id: ids.n, parent_id: ids.par, display_prefix: p.name }));
    await pin(b);
    await deleteForGood(c, ids.n);
    await makeNote(c, ids.n, "n again");
    await pin(c);
    await exchange(c, b);
    const unpin = (p: Peer) => onNode(p.node, async () => {
      for (const r of (await q<{ id: string }>(`SELECT id::text FROM note_pointers WHERE target_id = $1`, [ids.n])).rows) await p.call("DELETE", `/api/pointers/${r.id}`);
    });
    await unpin(b);
    await pin(b);
    await unpin(c);
    await exchange(c, b);
    await pin(b);
    return { ids, pin, b };
  };
  const settles = async (ids: { n: string }) => {
    const b = peers[1]!;
    // what B writes afterwards, which a refused package would hold back with everything else
    const later = randomUUID();
    await makeNote(b, later, "later");
    for (let round = 0; round < 3; round++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    const on = <T>(sql: string, params: unknown[]) => Promise.all(peers.map((p) => onNode(p.node, async () => (await q(sql, params)).rows as T[])));
    expect((await on(`SELECT id FROM content_nodes WHERE id = $1`, [later])).map((r) => r.length), "the note B made afterwards").toEqual([1, 1, 1]);
    const shown = await on(`SELECT display_prefix, order_key FROM note_pointers WHERE target_id = $1`, [ids.n]);
    expect(shown[0]).toHaveLength(1);
    expect(shown[1]).toEqual(shown[0]);
    expect(shown[2]).toEqual(shown[0]);
  };

  it("every exchange is taken and what was written afterwards arrives everywhere", async () => {
    peers = await manyPeers(open, 3);
    await run();
  }, 600_000);

  it("a node that already stored the copies without their creation is not refused for ever", async () => {
    peers = await manyPeers(open, 3);
    await run(storeAsTheOldMergeDid);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    // 這台還留著的照抄不影響看得到的內容，下次合併清掉: who took B's packages stored none of it, and B drops its own at its next merge of the row
    expect([await orphansOn(a), await orphansOn(c)]).toEqual([0, 0]);
    expect(await orphansOn(b), "control: B was sent the row by nobody, so it still has them").toBeGreaterThan(0);
    await resendAll(a, b);
    expect(await orphansOn(b)).toBe(0);
  }, 600_000);

  // Such copies must stay on the node that has them: once taken elsewhere, the next time the note was made again no `*` there had seen their creation, and the
  // healthy node was the one refused (and a device that joined from it).
  it("a stuck node's copies are stored nowhere else, so the note made again once more leaves every node's packages taken", async () => {
    // D holds the two notes and then stays away: it meets only A
    peers = await manyPeers(open, 4);
    const [a, b, c, d] = peers as unknown as [Peer, Peer, Peer, Peer];
    const { ids, pin, b: stuck } = await history();
    await storeAsTheOldMergeDid(stuck);
    await deleteForGood(b, ids.n);
    await makeNote(b, ids.n, "n once more");
    await pin(b);
    for (let round = 0; round < 2; round++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    expect([await orphansOn(a), await orphansOn(c)], "nobody took the copies").toEqual([0, 0]);
    const later = randomUUID();
    await makeNote(a, later, "later");
    for (let round = 0; round < 2; round++) await exchange(a, d);
    const holds = (p: Peer) => onNode(p.node, async () => (await q(`SELECT id FROM content_nodes WHERE id = $1`, [later])).rowCount);
    expect(await holds(d), "A's new note on D").toBe(1);
    // and a new device that joins from A's snapshot
    expect(await holds(await joinFrom(a)), "A's new note on a device that joined from A").toBe(1);
  }, 600_000);

  // A snapshot writes the stamps as they are, past the merge: the device that joins from a stuck node holds its copies too, until it merges the row.
  it("a device that joined from a stuck node is taken by the others, also after it makes the note again itself", async () => {
    peers = await manyPeers(open, 3);
    const a = peers[0]!;
    const { ids, pin, b } = await history();
    await storeAsTheOldMergeDid(b);
    const e = await joinFrom(b);
    expect(await orphansOn(e), "control: the copies came with the snapshot").toBeGreaterThan(0);
    await admit(a, e);
    await admit(e, a);
    await exchange(b, a);
    await resendAll(e, a);
    expect(await orphansOn(a)).toBe(0);
    await deleteForGood(e, ids.n);
    await makeNote(e, ids.n, "n once more");
    await pin(e);
    const later = randomUUID();
    await makeNote(e, later, "later");
    await exchange(e, a);
    expect(await onNode(a.node, async () => (await q(`SELECT id FROM content_nodes WHERE id = $1`, [later])).rowCount), "the joined device's new note on A").toBe(1);
    expect(await orphansOn(a)).toBe(0);
  }, 600_000);
});
