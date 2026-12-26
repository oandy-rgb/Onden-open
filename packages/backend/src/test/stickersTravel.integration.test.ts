// A person's stickers travel between their devices by change bundle (migration 259; proposal stickers-2026-12-06 §2). On two real databases that joined
// from one snapshot:
//   - a sticker saved before the join comes with the snapshot (rows and stamps);
//   - a rename on one node and a favourite on the other both stay (two units);
//   - two renames (or moves) end as the later one on both, in either arrival order, with nothing kept beside it (`conflicts: "written-wins"`, stickersWrittenWins.integration.test.ts);
//   - a received sticker whose content no honest version writes, or whose source / licence / author is not text, is refused whole (bundle_malformed), one test
//     per refusal of checkSticker, and nothing is written.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, exchange, expectSame, peerOf, peerStateOf, resendAll, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { sourceOf } from "../spine/stampedMerge/dbUnits.js";
import { importStickers } from "../services/stickers.js";
import { restoreEvent } from "../services/eventRestore/index.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const CONTENT = JSON.stringify({ v: 1, box: { w: 20, h: 10 }, ink: { strokes: [{ id: "s1", points: [[0, 0], [20, 10]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] });
const as = (p: Peer, sql: string, params: unknown[]) => onNode(p.node, () => writeAsOwner(p, sql, params));
const saved = (p: Peer, id: string, name = "貓") => as(p, `INSERT INTO stickers (id, workspace_id, actor_id, name, set_name, content) VALUES ($1, $2, $3, $4, '動物', $5::jsonb)`,
  [id, p.ws, p.owner.id, name, CONTENT]);
const set = (p: Peer, id: string, column: "name" | "set_name" | "favourite", value: unknown) => as(p, `UPDATE stickers SET ${column} = $2 WHERE id = $1`, [id, value]);
const stickerOn = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ name: string; set_name: string; favourite: boolean }>(
  `SELECT name, set_name, favourite FROM stickers WHERE id = $1`, [id])).rows[0]);
const headsOf = (p: Peer) => onNode(p.node, async () => (await q<{ n: number }>(
  `SELECT count(*)::int AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'stickers'`, [p.ws])).rows[0]!.n);

/** Two nodes holding one workspace (B joined from A's snapshot), each taking the other's bundles. `before`: written on A before the snapshot is taken. */
async function pair(before?: (a: Peer) => Promise<unknown>): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  if (before) await before(a);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  return { a, b };
}
async function settle(first: Peer, second: Peer, label: string): Promise<void> {
  await exchange(first, second); await exchange(second, first); await exchange(first, second);
  await expectSame(first, second, label);
  expect((await exchange(second, first)).stored, `${label}: one more round`).toBe(0);
  expect((await resendAll(first, second)).stored, `${label}: a full resend`).toBe(0);
}
type Row = Extract<ChangeBundle["items"][number], { kind: "row" }>;
const rowsOf = (bundle: ChangeBundle, table: string): Row[] => bundle.items.filter((i): i is Row => i.kind === "row" && i.table === table);

describe.skipIf(!isTestDatabase())("stickers travel by bundle (migration 259)", () => {
  it("a sticker saved before the join comes with the snapshot, rows and stamps", async () => {
    const id = randomUUID();
    const { a, b } = await pair((a) => saved(a, id));
    expect(await stickerOn(b, id)).toEqual({ name: "貓", set_name: "動物", favourite: false });
    await expectSame(a, b, "after the join");
  }, 600_000);

  it("a rename on one node and a favourite on the other both stay", async () => {
    const { a, b } = await pair();
    const id = randomUUID();
    await saved(a, id);
    await exchange(a, b);
    await set(a, id, "name", "小貓");
    await set(b, id, "favourite", true);
    await settle(a, b, "rename and favourite");
    expect(await stickerOn(a, id)).toEqual({ name: "小貓", set_name: "動物", favourite: true });
    expect(await stickerOn(b, id)).toEqual({ name: "小貓", set_name: "動物", favourite: true });
  }, 600_000);

  for (const first of ["A", "B"] as const) {
    it(`two renames and two moves end as the later ones on both, nothing kept beside them (${first} sends first)`, async () => {
      const { a, b } = await pair();
      const id = randomUUID();
      await saved(a, id);
      await exchange(a, b);
      await set(a, id, "name", "貓");
      await set(a, id, "set_name", "動物們");
      await set(b, id, "name", "小貓");      // later, not knowing of A's
      await set(b, id, "set_name", "寵物");
      const [x, y] = first === "A" ? [a, b] : [b, a];
      await settle(x, y, `${first} first`);
      expect(await stickerOn(a, id)).toMatchObject({ name: "小貓", set_name: "寵物" });
      expect(await stickerOn(b, id)).toMatchObject({ name: "小貓", set_name: "寵物" });
      expect(await headsOf(a)).toBe(0);
      expect(await headsOf(b)).toBe(0);
    }, 600_000);
  }

  // One case per refusal of checkSticker (dbUnits.ts) and of stickerReceiveProblem: what each replaces in the received row's values, and the reason refused.
  const content = (broken: string) => (values: Record<string, unknown>) => { values.content = JSON.parse(broken) as unknown; };
  for (const [label, breakRow, reason] of [
    ["content that is not JSON", (values: Record<string, unknown>) => { values.content = "{ not json"; }, "a sticker's content is not JSON"],
    ["a source that is not text", (values: Record<string, unknown>) => { values.source = 7; }, "a sticker's source is not text"],
    ["a licence that is not text", (values: Record<string, unknown>) => { values.licence = { name: "CC0" }; }, "a sticker's licence is not text"],
    ["an author that is not text", (values: Record<string, unknown>) => { values.author = ["someone"]; }, "a sticker's author is not text"],
    ["content that is not an object", content("[1, 2]"), "a sticker's content is not an object"],
    ["no version", content(JSON.stringify({ ...JSON.parse(CONTENT), v: 0 })), "a sticker's version is not a positive whole number"],
    ["a box that is not two sizes", content(JSON.stringify({ ...JSON.parse(CONTENT), box: { w: "wide" } })), "a sticker's box is not two sizes"],
    ["ink without shapes", content(JSON.stringify({ ...JSON.parse(CONTENT), ink: { strokes: [] } })), "a sticker's ink is not strokes and shapes"],
    ["texts that are not a list", content(JSON.stringify({ ...JSON.parse(CONTENT), texts: "hi" })), "a sticker's texts are not a list"],
    ["pictures that are not a list", content(JSON.stringify({ ...JSON.parse(CONTENT), images: {} })), "a sticker's pictures are not a list"],
    ["a picture not named by a sha-256", content(JSON.stringify({ ...JSON.parse(CONTENT), images: [{ x: 0, y: 0, w: 1, h: 1, hash: "abc", type: "image/png" }] })), "a sticker's picture is not named by a sha-256"],
    ["a picture of a type no version stores", content(JSON.stringify({ ...JSON.parse(CONTENT), images: [{ x: 0, y: 0, w: 1, h: 1, hash: "a".repeat(64), type: "image/gif" }] })), "a sticker's picture has a type no version stores"],
  ] as const) {
    it(`received: a sticker with ${label} is refused whole (bundle_malformed) and nothing is written`, async () => {
      const { a, b } = await pair();
      const id = randomUUID();
      await saved(a, id);
      const bundle = await bundleFor(a, b);
      const row = rowsOf(bundle, "stickers")[0]!;
      expect(row.values).toBeDefined();
      breakRow(row.values!);
      const before = await peerStateOf(b);
      const refused = await take(b, bundle).then(() => null, (e: { code?: string; message?: string }) => e);
      expect(refused?.code).toBe("bundle_malformed");
      expect(refused?.message, "refused by checkSticker, for this reason").toContain(`(stickers: ${reason})`);
      expect(JSON.stringify(await peerStateOf(b))).toBe(JSON.stringify(before));
      expect(await stickerOn(b, id)).toBeUndefined();
    }, 600_000);
  }

  it("negative control: without checkSticker the same bad picture is taken (the refusal above is the check's, not the database's)", async () => {
    const check = sourceOf("stickers").check as { row: (r: unknown) => string | null };
    const was = check.row;
    try {
      check.row = () => null;
      const { a, b } = await pair();
      const id = randomUUID();
      await saved(a, id);
      const bundle = await bundleFor(a, b);
      rowsOf(bundle, "stickers")[0]!.values!.content = { ...JSON.parse(CONTENT), images: [{ x: 0, y: 0, w: 1, h: 1, hash: "abc", type: "image/gif" }] };
      await take(b, bundle);
      expect(await stickerOn(b, id)).toBeDefined();
      for (const n of open.splice(0)) await n.close().catch(() => undefined);
    } finally {
      check.row = was;
    }
  }, 600_000);

  it("received: a sticker past this version's save limits (a later version's) is taken, not refused", async () => {
    const { a, b } = await pair();
    const id = randomUUID();
    await saved(a, id);
    const bundle = await bundleFor(a, b);
    const row = rowsOf(bundle, "stickers")[0]!;
    const many = Array.from({ length: 2500 }, (_, i) => ({ id: `s${i}`, points: [[0, 0], [1, 1]], color: "#000000", size: 1, toolId: "pen" }));
    row.values!.content = { ...JSON.parse(CONTENT), v: 2, requires: ["later"], ink: { strokes: many, shapes: [] } };
    await take(b, bundle);
    expect(await stickerOn(b, id)).toMatchObject({ name: "貓" });
  }, 600_000);

  it("the same library imported on both devices before they exchange is one row per item", async () => {
    const { a, b } = await pair();
    const body = () => ({ id: randomUUID(), set_name: "圖示", library: "https://excalidraw.com", file: "icons.excalidrawlib", licence: "mit" as const, author: "", put_back: false,
      items: [{ key: "a", name: "貓", content: JSON.parse(CONTENT) as { box: { w: number; h: number } } }] });
    for (const p of [a, b]) await onNode(p.node, () => importStickers(p.owner, body()));
    await settle(a, b, "both imported");
    for (const p of [a, b]) expect(await onNode(p.node, async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM stickers WHERE source = $1`, ["excalidraw-lib"])).rows[0]!.n)).toBe(1);
  }, 600_000);

  it("each device can undo its own import of a library both imported, after they exchanged", async () => {
    for (const undoer of ["first", "second"] as const) {
      const { a, b } = await pair();
      const body = () => ({ id: randomUUID(), set_name: "圖示", library: `lib-${undoer}`, file: "icons.excalidrawlib", licence: "mit" as const, author: "", put_back: false,
        items: [{ key: "a", name: "貓", content: JSON.parse(CONTENT) as { box: { w: number; h: number } } }] });
      const first = await onNode(a.node, () => importStickers(a.owner, body()));
      await new Promise((done) => setTimeout(done, 20));
      const second = await onNode(b.node, () => importStickers(b.owner, body()));
      await settle(a, b, "both imported");
      const [peer, done] = undoer === "first" ? [a, first] : [b, second];
      const undone = await onNode(peer.node, () => restoreEvent(done.event_id!, { actor: peer.owner, workspaceId: peer.ws, cascade: false }));
      expect(undone, `the ${undoer} importer's undo`).not.toHaveProperty("code");
      await settle(a, b, "undone");
      for (const p of [a, b]) expect(await onNode(p.node, async () => (await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM stickers WHERE source = 'excalidraw-lib' AND deleted_at IS NULL`)).rows[0]!.n)).toBe(0);
      for (const n of open.splice(0)) await n.close();
    }
  }, 600_000);
});
