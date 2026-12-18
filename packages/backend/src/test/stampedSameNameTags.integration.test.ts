// One person's two devices that each make a tag of one name under one parent before they exchange end with ONE tag (issue #2553, the owner's rule of
// 2026-12-09: the same person → one tag; two people → both kept, the later shown as "name (2)": issue #2562, migration 311).
// The rule: a tag's id is its place, its name and its maker (`derivedIdName.tag`; services/tagHierarchy.ts createTag, frontend tagWriter.create), so both made the same
// row, and the merge core joins what each wrote on it unit by unit — the later write shown, the other kept as a conflict head (unit.ts mergeUnit, the same
// rule as the owner's (a) of 2026-11-22 for two anchors / two tasks). Nothing is "merged away": there is one row, so every reference (a note tagged with it,
// a function on it, a tag under it) names it on every node. The person is told once, in plain words (rules/tagMadeTwice.ts tagsMadeTwice).
// Here: two nodes in both orders of arrival, three nodes, tags given different colours, schema keys and functions, notes tagged on both sides, a tag that
// another tag sits under; the negative controls (another name, another parent: two tags), and two ids of one name (a node whose derived id was taken, two
// people): both kept, the later shown as 「期中考 (2)」 on every node (services/tagShownNames.ts).
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { derivedIdName } from "@onden/markdown";
import { derivedId } from "../services/derivedIds.js";
import { readTagCatalog } from "../services/tagCatalog.js";
import { tagIdForWrittenName } from "../services/tagHierarchy.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeCaller } from "./helpers/stampedWorld.js";
import type { ActorCtx } from "../types.js";
import { registerStandInFunction } from "./helpers/registerStandInFunction.js";
import { bundleFor, exchange, expectSame, peerStateOf, take, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NAME = "期中考";
const makeTag = (p: Peer, name = NAME, parentId?: string): Promise<string> =>
  onNode(p.node, async () => ((await p.call("POST", "/api/tags", parentId ? { name, parent_id: parentId } : { name })) as { id: string }).id);
const liveTags = (p: Peer, name = NAME) => onNode(p.node, async () => (await q<{ id: string }>(
  `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = $2 AND deleted_at IS NULL ORDER BY id`, [p.ws, name])).rows.map((r) => r.id));
const tagged = (p: Peer, tag: string) => onNode(p.node, async () => (await q<{ id: string }>(
  `SELECT node_id::text AS id FROM node_tags WHERE tag_id = $1 ORDER BY 1`, [tag])).rows.map((r) => r.id));
const tagRow = (p: Peer, tag: string) => onNode(p.node, async () => (await q<{ color: string | null; schema: Record<string, unknown> | null }>(
  `SELECT tag_color AS color, tag_schema AS schema FROM content_nodes WHERE id = $1`, [tag])).rows[0]);
const functionsOn = (p: Peer, tag: string) => onNode(p.node, async () => (await q<{ fn: string; config: Record<string, unknown> }>(
  `SELECT function_id AS fn, config FROM function_refs WHERE holder_node_id = $1 ORDER BY 1`, [tag])).rows);
const newNote = (p: Peer, title: string): Promise<string> =>
  onNode(p.node, async () => ((await p.call("POST", "/api/nodes", { title, markdown: "", space_id: p.space })) as { id: string }).id);
const tagNote = (p: Peer, note: string, tag: string) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/tags/${tag}`));
/** A schema key written as a person writes it (the generator's `schemaKey`: the column's JSON trigger stamps it key by key). */
const schemaKey = (p: Peer, tag: string, key: string, type: string) => onNode(p.node, async () => {
  const schema = (await q<{ s: Record<string, unknown> | null }>(`SELECT tag_schema AS s FROM content_nodes WHERE id = $1`, [tag])).rows[0]?.s ?? {};
  await writeAsOwner(p, `UPDATE content_nodes SET tag_schema = $2::jsonb WHERE id = $1`, [tag, JSON.stringify({ ...schema, [key]: { type } })]);
});
/** A live note every node holds (the snapshot gave it to all): what both sides tag. */
const sharedNote = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(
  `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND node_type = 'content' AND deleted_at IS NULL ORDER BY id LIMIT 1`, [p.ws, p.space])).rows[0]!.id);

/** The live tags of NAME and the name the catalog shows each under (services/tagCatalog.ts readTagCatalog, through tagShownNames.ts). */
const shownNames = (p: Peer) => onNode(p.node, async () => new Map((await readTagCatalog(p.owner, p.ws) as Array<{ id: string; name: string }>)
  .filter((t) => t.name === NAME || t.name.startsWith(`${NAME} (`)).map((t) => [t.id, t.name] as const)));
/** The tag a name written in a note means there (tagHierarchy.ts tagIdForWrittenName). */
const writtenAs = (p: Peer, name: string) => onNode(p.node, async () => (await tagIdForWrittenName(p.ws, name, { create: false })).id);

/** What each of two devices does with its 「期中考」 before they exchange: a colour, a schema key, the review function with a config of its own, a note of its
 *  own and the shared note tagged. B writes after A (its writes are the later ones). */
async function writeApart(a: Peer, b: Peer) {
  const tag = derivedId(derivedIdName.tag(a.ws, null, NAME, a.owner.id));
  const shared = await sharedNote(a);
  expect(await makeTag(a), "A made it under its place, name and maker").toBe(tag);
  expect(await makeTag(b), "and B too").toBe(tag);
  await onNode(a.node, () => a.call("PATCH", `/api/tags/${tag}`, { color: "#aa0000" }));
  await schemaKey(a, tag, "due", "text");
  await onNode(a.node, () => a.call("PUT", `/api/tags/${tag}/functions/review`, { config: { limit: "a" } }));
  const noteA = await newNote(a, "A's note");
  await tagNote(a, noteA, tag);
  await tagNote(a, shared, tag);
  // a tag of A's under it: a reference to the tag by its id, from another row
  const subject = await makeTag(a, "第一次", tag);
  await onNode(b.node, () => b.call("PATCH", `/api/tags/${tag}`, { color: "#00bb00" }));
  await schemaKey(b, tag, "size", "number");
  await onNode(b.node, () => b.call("PUT", `/api/tags/${tag}/functions/review`, { config: { sort: "b" } }));
  const noteB = await newNote(b, "B's note");
  await tagNote(b, noteB, tag);
  await tagNote(b, shared, tag);
  return { tag, shared, noteA, noteB, subject };
}

/** Each node holds one 「期中考」, the same row, with every note either side tagged, the later colour shown and the earlier kept as a conflict, both schema
 *  keys, one review function, and the other tag's reference resolves. */
async function expectOneTag(peers: readonly Peer[], w: Awaited<ReturnType<typeof writeApart>>) {
  for (const p of peers) {
    expect(await liveTags(p), `${p.name}: one tag`).toEqual([w.tag]);
    expect(await tagged(p, w.tag), `${p.name}: the notes both sides tagged`).toEqual([w.shared, w.noteA, w.noteB].sort());
    const row = (await tagRow(p, w.tag))!;
    expect(row.color, `${p.name}: the later colour`).toBe("#00bb00");
    expect(Object.keys(row.schema ?? {}).filter((k) => k === "due" || k === "size").sort(), `${p.name}: both schema keys`).toEqual(["due", "size"]);
    expect((await functionsOn(p, w.tag)).map((f) => f.fn), `${p.name}: one review function`).toEqual(["review"]);
    const under = await onNode(p.node, async () => (await q<{ parent: string | null }>(`SELECT parent_id::text AS parent FROM content_nodes WHERE id = $1`, [w.subject])).rows[0]?.parent);
    expect(under, `${p.name}: 第一次 is under the one tag`).toBe(w.tag);
    const { conflicts } = await peerStateOf(p);
    expect(conflicts.some((c) => c.startsWith(`${w.tag}/color/`) && c.endsWith("/#aa0000")), `${p.name}: A's colour is kept as a conflict, to be chosen back`).toBe(true);
  }
}

describe.skipIf(!isTestDb)("a tag of one name made on two devices before they exchange is one tag (issue #2553)", () => {
  registerStandInFunction();
  for (const order of ["A's bundle first", "B's bundle first"] as const) {
    it(`two nodes, ${order}: one tag, every note either side tagged, the later colour with the earlier kept, both schema keys, one function; the person is told once`, async () => {
      const [a, b] = await threePeers(open);
      const w = await writeApart(a!, b!);
      // both bundles read before either is taken: neither node has seen the other's tag
      const ab = await bundleFor(a!, b!), ba = await bundleFor(b!, a!);
      const [first, second] = order === "A's bundle first" ? [[b!, ab], [a!, ba]] as const : [[a!, ba], [b!, ab]] as const;
      const reports = [await take(first[0], first[1]), await take(second[0], second[1])];
      await exchange(a!, b!); await exchange(b!, a!);
      await expectSame(a!, b!, "after the exchange");
      await expectOneTag([a!, b!], w);
      for (const r of reports) {
        expect(r.notices.filter((n) => n.kind === "tag-made-twice"), "told once, with the setting the two gave different values")
          .toEqual([{ to: a!.owner.id, note: w.tag, kind: "tag-made-twice", fields: ["color"] }]);
      }
      // one more round and a full resend change nothing and refuse nothing
      const again = await exchange(a!, b!);
      expect(again.stored).toBe(0);
      await expectSame(a!, b!, "one more round");
    }, 600_000);
  }

  for (const ring of [["A", "B", "C"], ["C", "B", "A"]] as const) {
    it(`three nodes, each makes it with its own colour, relayed ${ring.join(" → ")}: one tag on all three, the latest colour, the others kept`, async () => {
      const peers = await threePeers(open);
      const byName = new Map(peers.map((p) => [p.name, p]));
      const tag = derivedId(derivedIdName.tag(peers[0]!.ws, null, NAME, peers[0]!.owner.id));
      const colours = { A: "#110000", B: "#002200", C: "#000033" } as const;
      const notes = new Map<string, string>();
      for (const p of peers) {
        expect(await makeTag(p)).toBe(tag);
        await onNode(p.node, () => p.call("PATCH", `/api/tags/${tag}`, { color: colours[p.name as keyof typeof colours] }));
        const n = await newNote(p, `${p.name}'s note`);
        await tagNote(p, n, tag);
        notes.set(p.name, n);
      }
      const [x, y, z] = ring.map((n) => byName.get(n)!);
      // a relay: x → y, y → z (z then holds x's through y), z → x, then everyone to everyone
      await exchange(x!, y!); await exchange(y!, z!); await exchange(z!, x!);
      for (const [f, t] of [[x, y], [y, z], [z, x], [y, x], [z, y], [x, z]] as const) await exchange(f!, t!);
      await expectSame(peers[0]!, peers[1]!, "A and B");
      await expectSame(peers[1]!, peers[2]!, "B and C");
      for (const p of peers) {
        expect(await liveTags(p), `${p.name}: one tag`).toEqual([tag]);
        expect(await tagged(p, tag), `${p.name}: the three notes`).toEqual([...notes.values()].sort());
        expect((await tagRow(p, tag))!.color, `${p.name}: the last colour written (C's)`).toBe(colours.C);
        const { conflicts } = await peerStateOf(p);
        for (const c of [colours.A, colours.B]) expect(conflicts.some((k) => k.startsWith(`${tag}/color/`) && k.endsWith(`/${c}`)), `${p.name}: ${c} kept`).toBe(true);
      }
    }, 900_000);
  }

  it("negative control: another name stays another tag on both nodes; the same name under another parent is another id", async () => {
    const [a, b] = await threePeers(open);
    const root = await makeTag(a!), other = await makeTag(b!, "期末考");
    expect(other).not.toBe(root);
    await exchange(a!, b!); await exchange(b!, a!);
    await expectSame(a!, b!, "after the exchange");
    for (const p of [a!, b!]) {
      expect(await liveTags(p), `${p.name}: 期中考`).toEqual([root]);
      expect(await liveTags(p, "期末考"), `${p.name}: 期末考`).toEqual([other]);
    }
    // under another parent the id is another (the derivation names the parent). Not exchanged here: two tags of one title under two parents clash on their
    // slug (`tag-期中考`), on main as well, a finding of its own (README 「接上傳輸前必須完成」)
    const parent = await makeTag(a!, "課程");
    await exchange(a!, b!);
    expect(await makeTag(b!, NAME, parent)).toBe(derivedId(derivedIdName.tag(b!.ws, parent, NAME, b!.owner.id)));
    expect(derivedId(derivedIdName.tag(b!.ws, parent, NAME, b!.owner.id))).not.toBe(root);
    await onNode(b!.node, () => b!.call("PATCH", `/api/tags/${derivedId(derivedIdName.tag(b!.ws, parent, NAME, b!.owner.id))}`, { name: "期中考（課程）" }));
  }, 600_000);

  /** On B the derived id was taken (a 「期中考」 B made, put in the trash, and then made again), so B's second one has a random id; A, which never held B's first,
   *  made 「期中考」 under the derived id. Two live tags of one name under two ids: both kept (issue #2562; was bundle_unique_clash for every bundle after), the
   *  earlier-made keeps the name and the other is shown as 「期中考 (2)」, the same on both nodes whichever bundle came first; `#期中考` names the one that keeps it.
   *  "Earlier-made" is a row's FIRST creation (services/tagShownNames.ts): the derived-id row was first made by B, before B's random one, and A's later creation
   *  of it does not make it later. */
  for (const order of ["B's bundle first", "A's bundle first"] as const) {
    it(`a node whose derived id was taken makes the tag under a random id, ${order}: both kept, the later shown as 期中考 (2) on both`, async () => {
      const [a, b] = await threePeers(open);
      const first = await makeTag(b!);
      await onNode(b!.node, () => b!.call("DELETE", `/api/nodes/${first}`));
      const second = await makeTag(b!);
      expect(second, "the derived id is taken by the trashed one").not.toBe(first);
      expect(await makeTag(a!)).toBe(first);
      const noteA = await newNote(a!, "A's note"), noteB = await newNote(b!, "B's note");
      await tagNote(a!, noteA, first); await tagNote(b!, noteB, second);
      const ab = await bundleFor(a!, b!), ba = await bundleFor(b!, a!);
      if (order === "B's bundle first") { await take(a!, ba); await take(b!, ab); } else { await take(b!, ab); await take(a!, ba); }
      await exchange(a!, b!); await exchange(b!, a!);
      await expectSame(a!, b!, "after the exchange");
      // the derived-id row was first made by B before B's second: it keeps the name, though A's creation of it (the row's winning `*`) is the latest of all
      for (const p of [a!, b!]) {
        expect(await liveTags(p), `${p.name}: both kept`).toEqual([first, second].sort());
        expect(await tagged(p, first), `${p.name}: A's note on A's tag`).toEqual([noteA]);
        expect(await tagged(p, second), `${p.name}: B's note on B's tag`).toEqual([noteB]);
        expect(await shownNames(p), `${p.name}: the names shown`).toEqual(new Map([[first, NAME], [second, `${NAME} (2)`]]));
        expect(await writtenAs(p, NAME), `${p.name}: #期中考`).toBe(first);
        expect(await writtenAs(p, `${NAME} (2)`), `${p.name}: {期中考 (2)}`).toBe(second);
      }
    }, 600_000);
  }

  /** Two PEOPLE (the owner on A, the friend on B, both able to write) each make 「期中考」: two tags (the maker is in the derivation), both kept, the later one
   *  shown as 「期中考 (2)」 (rules/names.ts resolveTagNames; the owner's rule of 2026-12-09). Was `it.fails` (bundle_unique_clash) until migration 311. */
  it("two people each make it: both kept, the later shown as 期中考 (2) on both nodes", async () => {
    const [a, b] = await threePeers(open);
    const friend = await onNode(b!.node, async () => (await q<ActorCtx>(`SELECT id::text, name, 'editor' AS role, type FROM actors WHERE workspace_id = $1 AND name = 'Friend'`, [b!.ws])).rows[0]!);
    const byOwner = await makeTag(a!);
    const byFriend = await onNode(b!.node, async () => ((await makeCaller(friend)("POST", "/api/tags", { name: NAME })) as { id: string }).id);
    expect(byFriend, "two people, two ids").not.toBe(byOwner);
    await exchange(b!, a!); await exchange(a!, b!);
    await expectSame(a!, b!, "after the exchange");
    for (const p of [a!, b!]) {
      expect(await liveTags(p), p.name).toEqual([byOwner, byFriend].sort());
      expect(await shownNames(p), `${p.name}: the owner's, made first, keeps the name`).toEqual(new Map([[byOwner, NAME], [byFriend, `${NAME} (2)`]]));
    }
  }, 600_000);
});
