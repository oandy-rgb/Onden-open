// A note's tag color, kind and presentation are units (migration 254; own-node transport §2.12.4, item N11, the owner's choice 乙): a write of them after the
// note was made reaches the person's other device, as a title does. Two devices that write the same value are not in conflict (same content); two that write
// different values keep two heads for a person to choose.
// realPostgresAlso: two nodes are two databases of one server under real Postgres (helpers/distSim/postgresNodes.ts), the stamp triggers are the migrations' own.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { readUnit } from "../spine/stampedMerge/dbUnits.js";
import { conflictsOf } from "../spine/stampedMerge/unit.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A, and B made from A's snapshot, admitted to each other: the same notes and tags on both. */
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

type Fields = { tag_color: string | null; node_type: string; presentation: unknown };
const fieldsOf = (p: Peer, id: string) => onNode(p.node, async () =>
  (await q<Fields>(`SELECT tag_color, node_type, presentation FROM content_nodes WHERE workspace_id = $1 AND id = $2`, [p.ws, id])).rows[0]);
/** The units of the note (of `fields`) in conflict here: a head whose content differs from the one shown (stampedMerge/unit.ts conflictsOf, what a person is asked about). */
const conflictsHere = (p: Peer, id: string, fields: readonly string[] = ["color", "type", "presentation", "space"]) => onNode(p.node, async () => {
  const found: string[] = [];
  for (const field of fields) {
    const unit = await readUnit(p.ws, { table: "content_nodes", row: id, field });
    if (unit && conflictsOf(unit).length) found.push(field);
  }
  return found;
});

/** One note made on A and taken by B: the starting point of each case. */
async function noteOnBoth(a: Peer, b: Peer, title: string): Promise<string> {
  const note = await onNode(a.node, () => a.call("POST", "/api/nodes", { title: `${title} ${randomUUID().slice(0, 8)}`, markdown: "" })) as { id: string };
  await exchange(a, b);
  expect(await fieldsOf(b, note.id), "B took the note").toBeDefined();
  return note.id;
}

describe.skipIf(!isTestDatabase())("a note's tag color, kind and presentation travel (migration 254)", () => {
  it("a tag's color and a note's page design written on A after they were made reach B, and stay one value", async () => {
    const { a, b } = await pair();
    const tag = await onNode(a.node, () => a.call("POST", "/api/tags", { name: `colored-${randomUUID().slice(0, 8)}` })) as { id: string };
    const note = await noteOnBoth(a, b, "designed");
    expect(await fieldsOf(b, tag.id), "B took the tag").toMatchObject({ tag_color: "#888888", node_type: "class_tag" });
    await onNode(a.node, () => a.call("PATCH", `/api/tags/${tag.id}`, { color: "#3366cc" }));
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${note}`, { presentation: { layout: "page", cover: "" } }));
    await exchange(a, b);
    expect((await fieldsOf(b, tag.id))?.tag_color, "the color written on A, on B").toBe("#3366cc");
    expect((await fieldsOf(b, note))?.presentation, "the page design written on A, on B").toEqual({ layout: "page", cover: "" });
    expect([await conflictsHere(b, tag.id), await conflictsHere(b, note)]).toEqual([[], []]);
    // and back: B's later color reaches A over A's (B had seen it)
    await onNode(b.node, () => b.call("PATCH", `/api/tags/${tag.id}`, { color: "#aa3300" }));
    await exchange(b, a);
    expect((await fieldsOf(a, tag.id))?.tag_color).toBe("#aa3300");
    expect(await conflictsHere(a, tag.id)).toEqual([]);
  }, 600_000);

  it("a note made a tag on both devices before they exchange: the same kind is no conflict", async () => {
    const { a, b } = await pair();
    const note = await noteOnBoth(a, b, "turned");
    for (const p of [a, b]) await onNode(p.node, () => writeAsOwner(p, `UPDATE content_nodes SET node_type = 'class_tag' WHERE workspace_id = $1 AND id = $2`, [p.ws, note]));
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      expect((await fieldsOf(p, note))?.node_type, p.name).toBe("class_tag");
      expect(await conflictsHere(p, note), `${p.name}: the same content is not a conflict`).toEqual([]);
    }
  }, 600_000);

  it("different kinds written on the two devices before they exchange keep two heads on both, for a person to choose", async () => {
    const { a, b } = await pair();
    const note = await noteOnBoth(a, b, "split");
    await onNode(a.node, () => writeAsOwner(a, `UPDATE content_nodes SET node_type = 'class_tag' WHERE workspace_id = $1 AND id = $2`, [a.ws, note]));
    await onNode(b.node, () => writeAsOwner(b, `UPDATE content_nodes SET node_type = 'canvas' WHERE workspace_id = $1 AND id = $2`, [b.ws, note]));
    await exchange(a, b); await exchange(b, a);
    const [fa, fb] = [await fieldsOf(a, note), await fieldsOf(b, note)];
    expect(fa?.node_type, "both show the same head").toBe(fb?.node_type);
    expect(["class_tag", "canvas"]).toContain(fa?.node_type);
    for (const p of [a, b]) expect(await conflictsHere(p, note), `${p.name}: the other kind is kept as a head`).toEqual(["type"]);
  }, 600_000);
});
