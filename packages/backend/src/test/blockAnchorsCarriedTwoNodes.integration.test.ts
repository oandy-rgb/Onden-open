// `carried_anchors` through the real save (PATCH → applyBodyChange → moveAnchorsForBodyChange) and on to a second node: the node that
// takes the write reads the hint and stores where the anchor is; the other node takes those rows and works nothing out again.
// The rules for believing a hint are pinned without a database in blockAnchorsCarried.test.ts.
// Both engines: a node is a PGlite, or a database of the real server (helpers/distSim/postgresNodes.ts).
import { afterEach, describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { q, withTransaction } from "../db.js";
import { ensureBlockAnchor } from "../services/blockAnchors/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

async function twoNodes(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await fillFrom(nb, world, await capture(na, world, 12_000));
  const b = peerOf("B", nb, world);
  await admit(a, b);
  return { a, b };
}

const ITEM = "- [ ] 複習";
const BEFORE = `${ITEM}\n- [ ] 寫作業\n${ITEM}`;
/** The first item moved one step down, as the editor writes it. */
const AFTER = `- [ ] 寫作業\n${ITEM}\n${ITEM}`;
const MOVED = AFTER.indexOf(ITEM);
const CHANGES = ChangeSet.of([{ from: 0, to: ITEM.length + 1 }, { from: BEFORE.indexOf("\n- [ ] 複習"), insert: `\n${ITEM}` }], BEFORE.length);

const rowsOf = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT jsonb_build_object('a', anchor_id, 'f', from_utf16, 't', to_utf16, 's', status, 'q', quote, 'h', at_body_hash, 'cf', candidate_from_utf16, 'ct', candidate_to_utf16)::text AS r
     FROM block_anchors WHERE note_id = $1 ORDER BY anchor_id`, [note])).rows.map((r) => JSON.parse(r.r) as { a: string; f: number; t: number; s: string }));

/** A note on A with one anchor on its first item, on both nodes; A then saves the move with `hint` as the anchor's new place. */
async function saveMove(hint: ((id: string) => unknown) | null) {
  const { a, b } = await twoNodes();
  const note = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { title: "Carried", markdown: BEFORE, space_id: a.space })).id as string);
  const id = await onNode(a.node, () => withTransaction(async () => (await ensureBlockAnchor(a.ws, note, BEFORE, 0, { actor: a.owner }))!));
  await exchange(a, b);
  expect(CHANGES.apply(Text.of(BEFORE.split("\n"))).toString()).toBe(AFTER);
  await onNode(a.node, () => a.call("PATCH", `/api/nodes/${note}`, {
    markdown: AFTER, body_change: { changes: CHANGES.toJSON(), device: "d1", ...(hint ? { carried_anchors: [hint(id)] } : {}) },
  }));
  await exchange(a, b);
  await exchange(b, a);
  return { id, atA: await rowsOf(a, note), atB: await rowsOf(b, note) };
}

describe.skipIf(!isTestDb)("an anchor moved with the editor's hint, on two nodes", () => {
  it("stands on the moved paragraph, and the other node holds the same row", async () => {
    const { id, atA, atB } = await saveMove((anchor) => ({ id: anchor, from: MOVED, to: MOVED + ITEM.length }));
    expect(atA).toMatchObject([{ a: id, s: "valid", f: MOVED, t: MOVED + ITEM.length }]);
    expect(atB).toEqual(atA);
  }, 300_000);

  it("a hint that points at other words leaves what no hint leaves, on both nodes", async () => {
    const lied = await saveMove((anchor) => ({ id: anchor, from: 0, to: ITEM.length }));
    const none = await saveMove(null);
    const shape = (rows: Array<{ f: number; t: number; s: string }>) => rows.map(({ f, t, s }) => ({ f, t, s }));
    expect(shape(lied.atA)).toEqual(shape(none.atA));
    // With no hint the editor's change still tells the two apart: the other one stayed, so the inserted line is this one.
    expect(shape(none.atA)).toEqual([{ f: MOVED, t: MOVED + ITEM.length, s: "valid" }]);
    expect(lied.atB).toEqual(lied.atA);
    expect(none.atB).toEqual(none.atA);
  }, 300_000);
});
