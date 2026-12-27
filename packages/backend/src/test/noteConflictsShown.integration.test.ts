// The list of notes with two versions and "keep the version this device shows" over a body whose heads the note shows as one text (services/shownBody.ts,
// migration 255): a body the heads merged cleanly ('merged') is no conflict, so it is not listed; a body that is one ('conflict', 'needs-decision') is listed, and
// keeping it writes the text the note SHOWS, not the winning head (stampedMerge/README 「和另外兩張 PR 怎麼接」). Also pinned: what a person's delete of a task
// line does today on a merged note (refused while the anchors unit holds two heads; the note and the task are left as they were).
// Two or three nodes (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server).
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { bodyBaseHashOf, readUnit } from "../spine/stampedMerge/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import * as commits from "../services/nodeCommits.js";
import { refreshShownBodies } from "../services/shownBody.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { bundleOf } from "../spine/stampedBundle.js";
import { receiveChangeBundle } from "../spine/stampedImport.js";
import { exchange, peerStateOf, resendAll, settleOver, take, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { sha256Hex } from "../utils.js";

registerShippedModules();

const open: RealNode[] = [];
/** `lost`: what two heads share cannot be traced through the edit log (services/bodyLineage.ts), so heads with no base this node holds still ask for a
 *  decision, where the paragraph merge would otherwise find their common version and merge them. */
const trace = vi.hoisted(() => ({ lost: false }));
vi.mock("../services/bodyLineage.js", async (original) => {
  const real = await original<typeof import("../services/bodyLineage.js")>();
  return { ...real, mergeByHistory: async (...args: Parameters<typeof real.mergeByHistory>) => (trace.lost ? { reason: "chain_broken" as const } : real.mergeByHistory(...args)) };
});
// reset before, not after: the ending every test gets (helpers/stampedEnding.ts) has to run as the test did
beforeEach(() => { trace.lost = false; });

afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const LINE = "buy quetzalmilk";

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
/** A person's save of `text` on `p`, made from `base`, with a base on the stamp as the writer records it (`meta.base`; bodyShownView's `save`): `base` itself, or
 *  with `namedBase`, another text (one no node holds: the heads then have no base to merge from). */
async function save(p: Peer, id: string, text: string, base: string, namedBase = base): Promise<void> {
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
  await on(p, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id, sha256Hex(namedBase)]));
}
const stored = (p: Peer, id: string) => on(p, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m);
const loaded = async (p: Peer, id: string) => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const projectionKind = (p: Peer, id: string) => on(p, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "none");
const listed = (p: Peer) => on(p, () => p.call("GET", "/api/sync/conflicts")).then((r: { notes: { note_id: string; parts: string[] }[] }) => r.notes);
const keep = (p: Peer, id: string) => on(p, () => p.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {})) as Promise<{ kept: number }>;

async function twoPeersWithNote(): Promise<{ a: Peer; b: Peer; id: string }> {
  const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  return { a, b, id };
}

async function separateEdits(sawMerge: boolean, second: string) {
  const peers = await threePeers(open);
  const [a, b, c] = peers;
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space }));
  const id: string = made.id ?? made.node.id;
  const edit = (p: Peer, base: string, markdown: string) =>
    on(p, () => p.call("PATCH", `/api/nodes/${id}`, { base_markdown: base, markdown }));
  const versions = (p: Peer) => on(p, () => readUnit(p.ws, { table: "content_nodes", row: id, field: "body" }));
  await exchange(a, b);
  await exchange(a, c);
  await edit(a, BASE, BASE.replace("First paragraph.", "First draft."));
  await edit(b, BASE, BASE.replace("Third paragraph.", "Third draft."));
  await exchange(a, b);
  await exchange(b, a);
  const base = "# Plan\n\nFirst draft.\n\nSecond paragraph.\n\nThird draft.\n";
  expect(await loaded(a, id)).toBe(base);
  expect(await loaded(b, id)).toBe(base);
  if (sawMerge) await exchange(a, c);
  const held = await on(c, () => db.selectFrom("blobs").select("hash").where("hash", "=", sha256Hex(base)).executeTakeFirst());
  expect(Boolean(held)).toBe(sawMerge);
  await edit(b, base, base.replace("Second paragraph.", second));
  await edit(a, base, base.replace("First draft.", "First by A."));
  const left = await versions(a), right = await versions(b);
  expect(left).toHaveLength(1);
  expect(right).toHaveLength(1);
  const heads = [...left!, ...right!];
  expect(bodyBaseHashOf(heads)).toBe(sha256Hex(base));
  return { peers, id, base, heads, versions };
}

describe.skipIf(!isTestDatabase())("notes with two versions over a shown body: merged is no conflict, keeping writes what the note shows", () => {
  // A and B each send one head to C, before either writer knows about the other's edit.
  // Their common base is a previous merge, so no saved version can supply it to C.
  it.each([false, true])("separately delivered body heads agree on the text and conflict list (C saw the earlier merge: %s)", async (sawMerge) => {
    const { peers, id, heads, versions } = await separateEdits(sawMerge, "Second by B.");
    const [a, b, c] = peers;
    await settleOver([[a, c], [b, c], [c, a], [c, b]]);
    const check = async (p: Peer) => {
      const actual = await versions(p);
      expect(actual, p.name).toHaveLength(2);
      expect(actual, p.name).toEqual(expect.arrayContaining(heads));
      expect.soft(await loaded(p, id), p.name).toBe("# Plan\n\nFirst by A.\n\nSecond by B.\n\nThird draft.\n");
      expect.soft(await projectionKind(p, id), p.name).toBe("merged");
      expect.soft((await listed(p)).map(n => n.note_id), p.name).not.toContain(id);
    };
    for (const p of peers) await check(p);
    expect((await resendAll(a, c)).stored).toBe(0);
    await check(c);
  }, 600_000);

  // Simulate an older sender that left out the merged base. The receiver already holds both heads.
  // Even a full replay reports no row changes, so only the arrival of the base can repair the view.
  it.each(["whole", "segmented"])("a late base repairs the text, conflicts and link index without another write (%s)", async (how) => {
    trace.lost = true;
    const { peers: [a, b, c], id, base } = await separateEdits(false, "See [[Budget]].");
    await exchange(b, a);
    const want = "# Plan\n\nFirst by A.\n\nSee [[Budget]].\n\nThird draft.\n";
    expect(await loaded(a, id)).toBe(want);
    const pages = await on(a, () => readChangeBundle(a.owner, a.ws, {}, { pageBytes: 2_000, realign: [], to: null, before: null }));
    const full = bundleOf(pages);
    const history = full.history.filter(item => !(item.kind === "blob" && item.base && item.hash === sha256Hex(base)));
    expect(full.history.length - history.length).toBe(1);
    await take(c, { ...full, history });
    const links = (p: Peer) => on(p, () => db.selectFrom("note_link_index").select("link_lc").where("note_id", "=", id).executeTakeFirst());
    const writes = async () => {
      const { stamps, heads } = await peerStateOf(c);
      return {
        stamps, heads,
        clock: await on(c, () => db.selectFrom("sync_clock").select("next_seq").where("workspace_id", "=", c.ws).executeTakeFirst()),
        events: await on(c, () => db.selectFrom("domain_events").select(db.fn.max("id").as("last")).where("workspace_id", "=", c.ws).executeTakeFirst()),
      };
    };
    expect(await listed(c)).toMatchObject([{ note_id: id, parts: ["text"] }]);
    expect(await projectionKind(c, id)).toBe("needs-decision");
    expect(await links(c)).not.toEqual(await links(a));
    const before = await writes();
    const notify = vi.spyOn(commits, "nodeContentCommitted");
    onTestFinished(() => { notify.mockRestore(); });
    for (let n = 0; n < 2; n++) {
      const report = how === "whole" ? await take(c, full)
        : await on(c, () => receiveChangeBundle(c.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 } }));
      expect(report.stored).toBe(0);
      expect(report.events).toEqual([]);
      expect(await writes()).toEqual(before);
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ nodeId: id, markdown: want }), { received: true });
      expect.soft(await loaded(c, id)).toBe(want);
      expect.soft(await listed(c)).toEqual([]);
      expect.soft(await links(c)).toEqual(await links(a));
    }
  }, 600_000);

  it("a body the heads merged cleanly is not listed; keeping it chooses nothing and the note shows the same text", async () => {
    const { a, b, id } = await twoPeersWithNote();
    // B writes first (older: its head loses) and adds a task line under the second paragraph; A, later, changes the first (its head wins)
    await save(b, id, BASE.replace("Second paragraph.", `Second paragraph.\n\n- [ ] ${LINE} {task}`), BASE);
    await save(a, id, BASE.replace("First paragraph.", "First, by A."), BASE);
    await exchange(b, a);
    await exchange(a, b);
    for (const p of [a, b]) {
      expect(await projectionKind(p, id), p.name).toBe("merged");
      expect((await listed(p)).map((n) => n.note_id), `${p.name}: a clean merge is no conflict`).not.toContain(id);
    }
    const before = await loaded(a, id);
    expect(before).toContain(LINE);
    expect(before).toContain("First, by A.");
    expect(await keep(a, id), "nothing to choose").toEqual({ kept: 0 });
    expect(await loaded(a, id)).toBe(before);
  }, 600_000);

  it("a paragraph both changed ('conflict') is listed; keeping it writes the shown text, and the note shows what it showed before", async () => {
    const { a, b, id } = await twoPeersWithNote();
    // both change the first paragraph (a conflict there: the newer side's text), and B, the older, also adds a line under the second (merged in)
    await save(b, id, BASE.replace("First paragraph.", "First, by B.").replace("Second paragraph.", `Second paragraph.\n\n- [ ] ${LINE} {task}`), BASE);
    await save(a, id, BASE.replace("First paragraph.", "First, by A."), BASE);
    await exchange(b, a);
    await exchange(a, b);
    expect(await projectionKind(a, id)).toBe("conflict");
    expect((await listed(a)).find((n) => n.note_id === id)?.parts).toEqual(["text"]);
    const before = await loaded(a, id);
    expect(before, "the line only the losing head has is shown").toContain(LINE);
    expect(await stored(a, id), "and is not in the winning head").not.toContain(LINE);

    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    expect(await loaded(a, id), "what the note shows did not change").toBe(before);
    expect(await stored(a, id), "the shown text is now the body").toBe(before);
    expect(await projectionKind(a, id)).toBe("none");
    expect(await listed(a)).toEqual([]);
    // the choice reaches B: one head, the same text
    await exchange(a, b);
    expect(await projectionKind(b, id)).toBe("none");
    expect(await loaded(b, id)).toBe(before);
    expect(await listed(b)).toEqual([]);
  }, 600_000);

  it("heads with no base held here ('needs-decision') are listed; keeping writes the shown (newer) text", async () => {
    trace.lost = true;
    const { a, b, id } = await twoPeersWithNote();
    await save(b, id, BASE.replace("Second paragraph.", "Second, by B."), BASE, "a base no node holds");
    await save(a, id, BASE.replace("First paragraph.", "First, by A."), BASE, "a base no node holds");
    await exchange(b, a);
    await exchange(a, b);
    expect(await projectionKind(a, id)).toBe("needs-decision");
    expect((await on(a, () => refreshShownBodies(a.ws, [id], "changed"))).size).toBe(0);
    expect(await projectionKind(a, id)).toBe("needs-decision");
    expect((await listed(a)).map((n) => n.note_id)).toContain(id);
    const before = await loaded(a, id);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    expect(await loaded(a, id)).toBe(before);
    expect(await projectionKind(a, id)).toBe("none");
    expect(await listed(a)).toEqual([]);
  }, 600_000);

  // A person's delete of a task line on a merged note is the person's save of the shown text without the line (modules/tasks/placement.ts takeLineOut): the
  // line's anchor is retired inside that save, so the save ends the heads of the body and of the anchors unit (#2370; before, the retirement was a write of
  // its own ahead of the save and was refused, 409 sync_unit_in_conflict). The note leaves the list it was never on, and shows what it showed minus the line.
  it("a person's delete of a task line on a merged note goes through: the shown text loses the line, the heads end, the note is not listed", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const B2 = BASE.replace("Third paragraph.", "Third paragraph.\n\n- [ ] old errand {task}");
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: B2, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    await save(b, id, B2.replace("Second paragraph.", `Second paragraph.\n\n- [ ] ${LINE} {task}`), B2);
    await save(a, id, B2.replace("First paragraph.", "First, by A."), B2);
    await exchange(b, a);
    await exchange(a, b);
    expect(await projectionKind(a, id)).toBe("merged");
    const tasks = await on(a, async () => (await q<{ t: string }>(
      `SELECT b.task_id::text AS t FROM block_nodes b JOIN content_nodes n ON n.id = b.task_id WHERE b.note_id = $1 AND b.hidden_at IS NULL AND n.title LIKE '%quetzalmilk%'`, [id])).rows.map((r) => r.t));
    expect(tasks).toHaveLength(1);
    const shownBefore = await loaded(a, id);
    expect(shownBefore).toContain(LINE);
    await on(a, () => a.call("DELETE", `/api/nodes/${tasks[0]}`));
    const want = shownBefore.replace(`- [ ] ${LINE} {task}\n\n`, "");
    expect(want).not.toContain(LINE);
    expect(await loaded(a, id)).toBe(want);
    expect(await stored(a, id)).toBe(want);
    expect(await projectionKind(a, id)).toBe("none");
    expect(await listed(a)).toEqual([]);
    const live = await on(a, async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [tasks[0]])).rows[0]!.n);
    expect(live, "the task is in the trash").toBe("0");
    await exchange(a, b);
    expect(await loaded(b, id)).toBe(want);
    expect(await projectionKind(b, id)).toBe("none");
  }, 600_000);
});
