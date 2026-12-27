// A tag renamed on one node stays the paragraph's tag when another node saves the note (services/blockNodes.ts): the rename's event does not
// travel, the paragraph's rows and tags do. And what two nodes wrote beside each other is read again from the text.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import type { Peer } from "./helpers/stampedBundleWorld.js";
import { joinNode, pairOfNodes, routesOf } from "./helpers/twoRouteNodes.js";
import { settleBoth } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const pair = () => pairOfNodes(open);

const paragraphTags = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ title: string }>(
  `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
    WHERE b.note_id = $1 AND b.hidden_at IS NULL ORDER BY t.title`, [note])).rows.map((r) => r.title));

describe.skipIf(!isTestDatabase())("a renamed tag on two nodes", () => {
  it("B saves another paragraph after receiving A's rename: the paragraph stays on the renamed tag on both", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const tag = `書${randomUUID().slice(0, 4)}`, renamed = `${tag}籍`;
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: `一段 {${tag}}\n\n另一段`, space_id: a.space })).id as string;
    await settleBoth(a, b);
    const tagId = await onNode(a.node, async () => (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'class_tag'", [tag])).rows[0]!.id);
    await onA("PATCH", `/api/tags/${tagId}`, { name: renamed });
    await settleBoth(a, b);
    const body = (await onB("GET", `/api/nodes/${host}`)).markdown as string;
    await onB("PATCH", `/api/nodes/${host}`, { markdown: body.replace("另一段", "另一段，改過") });
    await settleBoth(a, b);
    for (const p of [a, b]) expect(await paragraphTags(p, host), p.name).toEqual([renamed]);
  }, 600_000);

  it("one node takes a tag out while the other edits the paragraph: the tag the text still says comes back on the next save", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const id = randomUUID().slice(0, 4), one = `書${id}`, two = `甲${id}`;
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: `一段 {${one}, ${two}}\n\n另一段`, space_id: a.space })).id as string;
    await settleBoth(a, b);
    await onA("PATCH", `/api/nodes/${host}`, { markdown: `一段 {${one}}\n\n另一段` });
    await onB("PATCH", `/api/nodes/${host}`, { markdown: `一段改了 {${one}, ${two}}\n\n另一段` });
    await settleBoth(a, b);
    const body = (await onB("GET", `/api/nodes/${host}`)).markdown as string;
    expect(body).toContain(`一段改了 {${one}, ${two}}`);
    await onB("PATCH", `/api/nodes/${host}`, { markdown: `${body}\n\n再一段` });
    await settleBoth(a, b);
    for (const p of [a, b]) expect(await paragraphTags(p, host), p.name).toEqual([one, two].sort());
  }, 600_000);

  // One node gives a paragraph another tag while the other edits its words: the text of one write beside the tags of the other.
  it.each([
    ["{書}", "{甲}"],
    ["{書, 甲}", "{書, 乙}"],
  ])("one node turns %s into %s while the other edits the paragraph: the next save carries what the text says", async (said, swapped) => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const id = randomUUID().slice(0, 4);
    const named = (words: string) => words.replace(/[書甲乙]/g, (n) => `${n}${id}`);
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: named("一段 {書}\n\n二 {書}\n\n三 {甲}\n\n四 {乙}"), space_id: a.space })).id as string;
    await onA("PATCH", `/api/nodes/${host}`, { markdown: named(`一段 ${said}\n\n二 {書}\n\n三 {甲}\n\n四 {乙}`) });
    await settleBoth(a, b);
    await onA("PATCH", `/api/nodes/${host}`, { markdown: named(`一段 ${swapped}\n\n二 {書}\n\n三 {甲}\n\n四 {乙}`) });
    await onB("PATCH", `/api/nodes/${host}`, { markdown: named(`一段改了 ${said}\n\n二 {書}\n\n三 {甲}\n\n四 {乙}`) });
    await settleBoth(a, b);
    const want = named(said).slice(1, -1).split(", ").sort();
    const first = (p: Peer) => onNode(p.node, async () => (await q<{ title: string }>(
      `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
        WHERE b.note_id = $1 AND b.hidden_at IS NULL AND b.text_cache LIKE '一段%' ORDER BY t.title`, [host])).rows.map((r) => r.title));
    for (const more of ["再一段", "又一段"]) {
      const body = (await onB("GET", `/api/nodes/${host}`)).markdown as string;
      expect(body).toContain(named(`一段改了 ${said}`));
      await onB("PATCH", `/api/nodes/${host}`, { markdown: `${body}\n\n${more}` });
      await settleBoth(a, b);
      for (const p of [a, b]) expect(await first(p), p.name).toEqual(want);
    }
  }, 600_000);

  // A node that joins after two writes to one paragraph met receives the words of one beside the tags of the other, for the first time.
  it.each([
    ["{書}", "{甲}"],
    ["{書, 甲}", "{甲}"],
    ["{書, 甲}", "{書, 乙}"],
  ])("a node that joins after one node turned %s into %s and the other edited the paragraph carries what the text says when it saves", async (said, swapped) => {
    const { a, b, world } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const id = randomUUID().slice(0, 4);
    const named = (words: string) => words.replace(/[書甲乙]/g, (n) => `${n}${id}`);
    const rest = "\n\n二 {書}\n\n三 {甲}\n\n四 {乙}";
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: named(`一段 {書}${rest}`), space_id: a.space })).id as string;
    await onA("PATCH", `/api/nodes/${host}`, { markdown: named(`一段 ${said}${rest}`) });
    await settleBoth(a, b);
    await onA("PATCH", `/api/nodes/${host}`, { markdown: named(`一段 ${swapped}${rest}`) });
    await onB("PATCH", `/api/nodes/${host}`, { markdown: named(`一段改了 ${said}${rest}`) });
    await settleBoth(a, b);
    const c = await joinNode(open, world, a, [a, b]);
    const onC = routesOf(c);
    const body = (await onC("GET", `/api/nodes/${host}`)).markdown as string;
    expect(body).toContain(named(`一段改了 ${said}`));
    await onC("PATCH", `/api/nodes/${host}`, { markdown: `${body}\n\n再一段` });
    await settleBoth(a, c);
    await settleBoth(a, b);
    const want = named(said).slice(1, -1).split(", ").sort();
    for (const p of [a, b, c]) {
      expect(await onNode(p.node, async () => (await q<{ title: string }>(
        `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
          WHERE b.note_id = $1 AND b.hidden_at IS NULL AND b.text_cache LIKE '一段%' ORDER BY t.title`, [host])).rows.map((r) => r.title)), p.name).toEqual(want);
    }
  }, 600_000);

  it("a node that joins after a rename keeps the paragraph on the renamed tag", async () => {
    const { a, b, world } = await pair();
    const onA = routesOf(a);
    const tag = `書${randomUUID().slice(0, 4)}`, renamed = `${tag}籍`;
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: `一段 {${tag}}\n\n另一段`, space_id: a.space })).id as string;
    const tagId = await onNode(a.node, async () => (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'class_tag'", [tag])).rows[0]!.id);
    await onA("PATCH", `/api/tags/${tagId}`, { name: renamed });
    await settleBoth(a, b);
    const c = await joinNode(open, world, a, [a, b]);
    const onC = routesOf(c);
    const body = (await onC("GET", `/api/nodes/${host}`)).markdown as string;
    await onC("PATCH", `/api/nodes/${host}`, { markdown: body.replace("另一段", "另一段，改過") });
    expect(await paragraphTags(c, host)).toEqual([renamed]);
  }, 600_000);

  // Paragraphs from before the records, on the node that RECEIVES the rename or merge: it matches them before it takes the change.
  it.each([
    ["renames", "一段 {書}", "書籍"],
    ["merges", "一段 {書/小說}", "小說"],
  ])("a node that %s a tag: the other node, which saves first, keeps a paragraph from before the records (%s)", async (how, said, kept) => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const id = randomUUID().slice(0, 4);
    const named = (words: string) => words.replace(/書籍|書|小說|閱讀/g, (n) => `${n}${id}`);
    const host = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: named(`${said}\n\n另一段\n\n別的 {閱讀}`), space_id: a.space })).id as string;
    await settleBoth(a, b);
    for (const p of [a, b]) await onNode(p.node, () => withEventTransaction(p.ws, () => q("UPDATE block_nodes SET tags_matched = NULL WHERE workspace_id = $1", [p.ws])));
    const tagOf = (title: string) => onNode(a.node, async () => (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'class_tag'", [title])).rows[0]!.id);
    const book = await tagOf(named("書"));
    if (how === "renames") await onA("PATCH", `/api/tags/${book}`, { name: named("書籍") });
    else await onA("POST", `/api/tags/${book}/merge`, { target_id: await tagOf(named("閱讀")) });
    await settleBoth(a, b);
    const body = (await onB("GET", `/api/nodes/${host}`)).markdown as string;
    await onB("PATCH", `/api/nodes/${host}`, { markdown: body.replace("另一段", "另一段，改過") });
    await settleBoth(a, b);
    for (const p of [a, b]) {
      expect(await onNode(p.node, async () => (await q<{ title: string }>(
        `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
          WHERE b.note_id = $1 AND b.text_cache LIKE '一段%'`, [host])).rows.map((r) => r.title)), p.name).toEqual([named(kept)]);
      expect(await onNode(p.node, async () => (await q("SELECT 1 FROM content_nodes WHERE title = $1 AND node_type = 'class_tag' AND deleted_at IS NULL", [named("書")])).rows.length), `${p.name}: the old tag is not made again`).toBe(0);
    }
  }, 600_000);

  // A bundle that leaves a tag's name, place and deletion as they were matches nothing.
  it.each([
    ["recolours a tag", [{ color: "#112233" }]],
    ["renames a tag and back", [{ name: "別名" }, { name: "書" }]],
  ] as const)("a node that %s: the other node writes no record", async (_how, patches) => {
    const { a, b } = await pair();
    const onA = routesOf(a);
    const id = randomUUID().slice(0, 4), tag = `書${id}`;
    await onA("POST", "/api/nodes", { id: randomUUID(), title: "Reading", markdown: `一段 {${tag}}`, space_id: a.space });
    await settleBoth(a, b);
    await onNode(b.node, () => withEventTransaction(b.ws, () => q("UPDATE block_nodes SET tags_matched = NULL WHERE workspace_id = $1", [b.ws])));
    const tagId = await onNode(a.node, async () => (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'class_tag'", [tag])).rows[0]!.id);
    for (const patch of patches) await onA("PATCH", `/api/tags/${tagId}`, "name" in patch ? { name: `${patch.name}${id}` } : patch);
    await settleBoth(a, b);
    expect(await onNode(b.node, async () => (await q("SELECT tags_matched FROM block_nodes WHERE workspace_id = $1 AND tags_matched IS NOT NULL", [b.ws])).rows)).toEqual([]);
  }, 600_000);

  it("two tags each moved under the other on two nodes: the exchange, a rename and what is written after still arrive", async () => {
    const { a, b } = await pair();
    const [onA, onB] = [routesOf(a), routesOf(b)];
    const id = randomUUID().slice(0, 4);
    const [one, two] = await Promise.all([`甲${id}`, `乙${id}`].map(async (name) => (await onA("POST", "/api/tags", { id: randomUUID(), name })).id as string));
    await settleBoth(a, b);
    await onA("PATCH", `/api/nodes/${one}`, { parent_id: two });
    await onB("PATCH", `/api/nodes/${two}`, { parent_id: one });
    await settleBoth(a, b);
    for (const p of [a, b]) {
      expect(await onNode(p.node, async () => (await q("SELECT 1 FROM content_nodes a JOIN content_nodes b ON b.id = a.parent_id AND a.id = b.parent_id WHERE a.id = $1", [one])).rows.length), `${p.name}: a cycle`).toBe(1);
    }
    await onA("PATCH", `/api/tags/${one}`, { name: `丙${id}` });
    const note = (await onA("POST", "/api/nodes", { id: randomUUID(), title: "After", markdown: "之後寫的", space_id: a.space })).id as string;
    await settleBoth(a, b);
    expect((await onB("GET", `/api/nodes/${note}`)).markdown).toBe("之後寫的");
    expect((await onNode(b.node, async () => (await q<{ title: string }>("SELECT title FROM content_nodes WHERE id = $1", [one])).rows[0]!.title))).toBe(`丙${id}`);
  }, 120_000);
});
