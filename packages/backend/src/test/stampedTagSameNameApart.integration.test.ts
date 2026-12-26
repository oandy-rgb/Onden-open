// Issue #2562: tags of one name made on two or three nodes before they exchange never stop the exchange (bundle_unique_clash), and every node ends with the
// same tags, the same names shown, the same tag behind a written `#旅行`, whatever the order the bundles came in.
//
// THE RULE (spine/stampedMerge/README.md 「跨列的唯一不由合併擋」; migration 311; services/tagShownNames.ts): the join keeps every row. One person's 「旅行」 made
// on two devices under the derived id (`#旅行` typed, a tag created with no id) is ONE row (issue #2553). Under two ids — a device that minted a random id (no actor
// id, a derived id taken), two people — both are kept with the notes tagged with each; the earlier-created (its `*` stamp, replicated) keeps the name, the other is
// SHOWN as 「旅行 (2)」 (rules/names.ts resolveTagNames), on every node alike; no write, no stamp.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { readTagCatalog } from "../services/tagCatalog.js";
import { tagIdForWrittenName } from "../services/tagHierarchy.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NAME = "旅行";
/** `#旅行` written in a note while offline from the others: the written-name rule makes the tag (no id given: the derived id). */
const writeHashTag = (p: Peer): Promise<string> => onNode(p.node, async () => ((await p.call("POST", "/api/tags/resolve-path", { path: NAME })) as { leaf_id: string }).leaf_id);
/** A tag made with an id the device minted itself (a device without its actor id mints a random one: frontend tagWriter.create). */
const makeTagWithId = (p: Peer, id: string, parent?: string) => onNode(p.node, () => p.call("POST", "/api/tags", { id, name: NAME, ...(parent ? { parent_id: parent } : {}) }));
const newTaggedNote = (p: Peer, title: string, tag: string) => onNode(p.node, async () => {
  const id = ((await p.call("POST", "/api/nodes", { title, markdown: "", space_id: p.space })) as { id: string }).id;
  await p.call("PUT", `/api/nodes/${id}/tags/${tag}`);
  return id;
});
/** What a node shows: each live tag of NAME (and its clash names) with the name it is shown under, the notes tagged with it, and the tag `#旅行` means there. */
const viewOf = (p: Peer) => onNode(p.node, async () => {
  const shown = (await readTagCatalog(p.owner, p.ws) as Array<{ id: string; name: string; parent_id: string | null }>)
    .filter((t) => t.name === NAME || t.name.startsWith(`${NAME} (`))
    .map((t) => ({ id: t.id, name: t.name, parent: t.parent_id }))
    .sort((x, y) => (x.id < y.id ? -1 : 1));
  const tagged: Record<string, string[]> = {};
  for (const t of shown) tagged[t.id] = (await q<{ id: string }>(`SELECT node_id::text AS id FROM node_tags WHERE tag_id = $1 ORDER BY 1`, [t.id])).rows.map((r) => r.id);
  return { shown, tagged, hashTag: (await tagIdForWrittenName(p.ws, NAME, { create: false })).id };
});

const T = (n: number) => `7a9c0000-0000-4000-8000-00000000000${n}`;

describe.skipIf(!isTestDatabase())("tags of one name made apart never stop the exchange (issue #2562)", () => {
  it("two nodes, both offline write #旅行 and tag a note: one tag, both notes on it", async () => {
    const [a, b] = await threePeers(open);
    const ta = await writeHashTag(a!), tb = await writeHashTag(b!);
    expect(tb, "one person: the derived id on both").toBe(ta);
    const na = await newTaggedNote(a!, "A trip", ta), nb = await newTaggedNote(b!, "B trip", tb);
    await exchange(a!, b!); await exchange(b!, a!);
    await expectSame(a!, b!, "A and B");
    for (const p of [a!, b!]) {
      const v = await viewOf(p);
      expect(v.shown, p.name).toEqual([{ id: ta, name: NAME, parent: null }]);
      expect(v.tagged[ta], p.name).toEqual([na, nb].sort());
      expect(v.hashTag, p.name).toBe(ta);
    }
  }, 600_000);

  for (const order of ["A to B first", "B to A first"] as const) {
    it(`two nodes, both offline make 旅行, one under an id it minted, ${order}: both kept with their notes, the later shown as 旅行 (2), the same on both`, async () => {
      const [a, b] = await threePeers(open);
      const ta = await writeHashTag(a!);
      const tb = T(1);
      await makeTagWithId(b!, tb);
      const na = await newTaggedNote(a!, "A trip", ta), nb = await newTaggedNote(b!, "B trip", tb);
      const [x, y] = order === "A to B first" ? [a!, b!] : [b!, a!];
      await exchange(x, y); await exchange(y, x);
      await expectSame(a!, b!, "A and B");
      const views = [await viewOf(a!), await viewOf(b!)];
      expect(views[1], "the same view on both").toEqual(views[0]);
      // A made its tag first: it keeps the name
      expect(views[0]!.shown).toEqual([{ id: ta, name: NAME, parent: null }, { id: tb, name: `${NAME} (2)`, parent: null }].sort((p, q2) => (p.id < q2.id ? -1 : 1)));
      expect(views[0]!.tagged).toEqual({ [ta]: [na], [tb]: [nb] });
      expect(views[0]!.hashTag).toBe(ta);
    }, 600_000);
  }

  // The issue's case and its relatives on three nodes: A and B each make 旅行 at the top under their own ids, C makes one under a tag of its own (another parent:
  // two tags, two slugs); every order of relaying among the three ends with the same tags, names, slugs and notes on all three.
  const orders: Array<[string, string, string]> = [["A", "B", "C"], ["A", "C", "B"], ["B", "A", "C"], ["B", "C", "A"], ["C", "A", "B"], ["C", "B", "A"]];
  for (const ring of orders) {
    it(`three nodes, relayed ${ring.join(" → ")}: every tag kept, the same names, slugs and notes on all three`, async () => {
      const peers = await threePeers(open);
      const byName = new Map(peers.map((p) => [p.name, p]));
      const [a, b, c] = [byName.get("A")!, byName.get("B")!, byName.get("C")!];
      await makeTagWithId(a, T(2));
      await makeTagWithId(b, T(3));
      await onNode(c.node, () => c.call("POST", "/api/tags", { id: T(4), name: "課程" }));
      await makeTagWithId(c, T(5), T(4));
      const notes = { [T(2)]: [await newTaggedNote(a, "A trip", T(2))], [T(3)]: [await newTaggedNote(b, "B trip", T(3))], [T(5)]: [await newTaggedNote(c, "C trip", T(5))] };
      const [x, y, z] = ring.map((n) => byName.get(n)!);
      await exchange(x!, y!); await exchange(y!, z!); await exchange(z!, x!);
      for (const [f, t] of [[x, y], [y, z], [z, x], [y, x], [z, y], [x, z]] as const) await exchange(f!, t!);
      await expectSame(a, b, "A and B");
      await expectSame(b, c, "B and C");
      const views = await Promise.all(peers.map(viewOf));
      for (const v of views.slice(1)) expect(v).toEqual(views[0]);
      // A made first: it keeps the top name; B's is shown as 旅行 (2); C's is under 課程, alone there
      expect(views[0]!.shown).toEqual([
        { id: T(2), name: NAME, parent: null }, { id: T(3), name: `${NAME} (2)`, parent: null }, { id: T(5), name: NAME, parent: T(4) },
      ]);
      expect(views[0]!.tagged).toEqual(notes);
      expect(views[0]!.hashTag).toBe(T(2));
      const slugs = await Promise.all(peers.map((p) => onNode(p.node, async () => (await q<{ id: string; slug: string }>(
        `SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [[T(2), T(3), T(5)]])).rows)));
      for (const s of slugs.slice(1)) expect(s).toEqual(slugs[0]);
      expect(new Set(slugs[0]!.map((r) => r.slug)).size, "three slugs").toBe(3);
    }, 900_000);
  }

  it("a name a person typed that looks like a clash name (旅行 (2)) is its own: the later 旅行 is shown as 旅行 (3), on both", async () => {
    const [a, b] = await threePeers(open);
    await makeTagWithId(a!, T(6));
    await onNode(a!.node, () => a!.call("POST", "/api/tags", { id: T(7), name: `${NAME} (2)` }));
    await makeTagWithId(b!, T(8));
    await exchange(a!, b!); await exchange(b!, a!);
    await expectSame(a!, b!, "A and B");
    for (const p of [a!, b!]) {
      expect((await viewOf(p)).shown, p.name).toEqual([
        { id: T(6), name: NAME, parent: null }, { id: T(7), name: `${NAME} (2)`, parent: null }, { id: T(8), name: `${NAME} (3)`, parent: null },
      ]);
      expect(await onNode(p.node, async () => (await tagIdForWrittenName(p.ws, `${NAME} (2)`, { create: false })).id), p.name).toBe(T(7));
      expect(await onNode(p.node, async () => (await tagIdForWrittenName(p.ws, `${NAME} (3)`, { create: false })).id), p.name).toBe(T(8));
    }
  }, 600_000);

  // The check asks what the tags are shown as AFTER the rename: the number the other tag is shown with is free once the keeper leaves the name.
  it("the tag that keeps 旅行 can be renamed to 旅行 (2), the name the other one is shown with until then; a third tag cannot", async () => {
    const [a, b] = await threePeers(open);
    await makeTagWithId(a!, T(6));
    await makeTagWithId(b!, T(8));
    await exchange(a!, b!); await exchange(b!, a!);
    const rename = (id: string) => onNode(a!.node, () => a!.call("PATCH", `/api/tags/${id}`, { name: `${NAME} (2)` }));
    await onNode(a!.node, () => a!.call("POST", "/api/tags", { id: T(7), name: "出差" }));
    await expect(rename(T(7))).rejects.toThrow("tag_name_conflict");
    await rename(T(6));
    await exchange(a!, b!);
    for (const p of [a!, b!]) {
      expect((await viewOf(p)).shown, p.name).toEqual([{ id: T(6), name: `${NAME} (2)`, parent: null }, { id: T(8), name: NAME, parent: null }]);
    }
  }, 600_000);

  // A tag's place in the order is its FIRST creation, not the winning `*`: A writes #旅行 (the derived id X), then C makes 旅行 under a random id Y, then B (the
  // same person as A) writes #旅行 too (X again, a later creation of the same row). X was made first and keeps the name on every node, before and after B's
  // creation arrives; reading the winning (latest) `*` flipped X to 「旅行 (2)」 on A once B's bundle came, and #旅行 to Y.
  it("three nodes: the same person's tag made again on a second device after another's arrived keeps its name, before and after", async () => {
    const [a, b, c] = await threePeers(open);
    const x = await writeHashTag(a!);
    const y = T(1);
    await makeTagWithId(c!, y);
    expect(await writeHashTag(b!), "B: the same derived id as A").toBe(x);
    await exchange(c!, a!);
    const before = await viewOf(a!);
    expect(before.shown, "A, with C's: X keeps the name").toEqual([{ id: x, name: NAME, parent: null }, { id: y, name: `${NAME} (2)`, parent: null }].sort((p, q2) => (p.id < q2.id ? -1 : 1)));
    expect(before.hashTag).toBe(x);
    await exchange(b!, a!);
    expect(await viewOf(a!), "A, after B's creation of X arrived: unchanged").toEqual(before);
    for (const [f, t] of [[a, b], [a, c], [b, c], [c, b], [b, a], [c, a]] as const) await exchange(f!, t!);
    await expectSame(a!, b!, "A and B");
    await expectSame(b!, c!, "B and C");
    for (const p of [a!, b!, c!]) {
      const v = await viewOf(p);
      expect(v.shown, p.name).toEqual(before.shown);
      expect(v.hashTag, p.name).toBe(x);
    }
  }, 900_000);

  it("a name a sibling is shown under (旅行 (2)) cannot be taken by a local create or rename while it is shown so", async () => {
    const [a, b] = await threePeers(open);
    await makeTagWithId(a!, T(2));
    await makeTagWithId(b!, T(3));
    await exchange(a!, b!); await exchange(b!, a!);
    expect((await viewOf(a!)).shown.find((t) => t.id === T(3))?.name).toBe(`${NAME} (2)`);
    const refused = (e: Error) => e.message;
    expect(await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: `${NAME} (2)` })).then(() => "made", refused)).toMatch(/409.*tag_name_conflict/);
    await onNode(a!.node, () => a!.call("POST", "/api/tags", { id: T(4), name: "別的" }));
    expect(await onNode(a!.node, () => a!.call("PATCH", `/api/tags/${T(4)}`, { name: `${NAME} (2)` })).then(() => "renamed", refused)).toMatch(/409.*tag_name_conflict/);
    // the tag shown so, sent back its shown name (a form closed unchanged), is not renamed
    const answer = await onNode(a!.node, () => a!.call("PATCH", `/api/tags/${T(3)}`, { name: `${NAME} (2)` })) as { name: string };
    expect(answer.name).toBe(`${NAME} (2)`);
    expect(await onNode(a!.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [T(3)])).rows[0]!.title)).toBe(NAME);
  }, 600_000);

  it("control: on one node a second live 旅行 under the same parent is still refused (409 tag_name_conflict)", async () => {
    const [a] = await threePeers(open);
    await makeTagWithId(a!, T(9));
    const refused = await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: NAME })).then(() => "made", (e: Error) => e.message);
    expect(refused).toMatch(/409.*tag_name_conflict/);
  }, 600_000);
});
