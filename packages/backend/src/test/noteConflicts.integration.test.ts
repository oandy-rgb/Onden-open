// The notes two devices changed without seeing each other, as the list shows them, and a person keeping the version their device shows (own-node transport batch 7,
// item 4; services/noteConflicts.ts, spine/noteConflicts.ts). The anchors-unit case (the AI write that waits for the choice) is anchorsReplicated's 「round 3, 7」.
// A note's body whose two heads the note shows merged (services/shownBody.ts): 'merged' is no conflict and is not listed; 'conflict' and 'needs-decision' are,
// and keeping the shown version writes the text the note shows (not the winning head), so it shows the same text after (stampedMerge/README 「和還沒合併的兩張
// PR 怎麼接」, PR #2320).
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, makeCaller, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, peerOf, resendAll, threePeers, type Peer, settleBoth } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { sha256Hex } from "../utils.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

const conflicts = (p: Peer) => onNode(p.node, () => p.call("GET", "/api/sync/conflicts")).then((r: { notes: unknown[] }) => r.notes);
const titleHeads = (p: Peer, id: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'`, [p.ws, id])).rows[0]!.n));
const titleOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [id])).rows[0]!.title);

/** The mark of the versions listed, which keeping sends back. */
const MARK = expect.stringMatching(/^[0-9a-f]{64}$/);

describe.skipIf(!isTestDb)("notes with two versions: the list, and keeping the one this device shows (batch 7, item 4)", () => {
  it("two devices rename one note: both list it as a title that differs; keeping on B ends it on both, and the title is the one B showed", async () => {
    const [na, nb] = [await openNode("a"), await openNode("b")];
    try {
      const world = await buildSourceWorld(na);
      const a = peerOf("A", na, world);
      // in the shared space the friend may read but not edit: they see the note listed, and may not choose
      const id = await onNode(na, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "Plan", markdown: "Plan", space_id: world.spaceB }).then((r: { id: string }) => r.id));
      // and one in a space the friend is not in: never in the friend's list
      const hidden = await onNode(na, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "Hidden", markdown: "Hidden", space_id: world.spaceA }).then((r: { id: string }) => r.id));
      await fillFrom(nb, world, await capture(na, world, 12_000));
      const b = peerOf("B", nb, world);
      await admit(a, b);
      expect(await conflicts(a)).toEqual([]);
      for (const [note, title] of [[id, "Plan"], [hidden, "Hidden"]] as const) {
        await onNode(na, () => a.call("PATCH", `/api/nodes/${note}`, { title: `${title} from A` }));
        await new Promise((r) => setTimeout(r, 5));
        await onNode(nb, () => b.call("PATCH", `/api/nodes/${note}`, { title: `${title} from B` }));
      }
      await settleBoth(a, b);
      const shown = await titleOf(a, id);
      const hiddenShown = await titleOf(a, hidden);
      expect(await titleOf(b, id)).toBe(shown);
      for (const p of [a, b]) {
        expect(await conflicts(p), p.name).toEqual([{ note_id: hidden, title: hiddenShown, parts: ["title"], shown: MARK }, { note_id: id, title: shown, parts: ["title"], shown: MARK }]);
      }
      const friend = makeCaller(world.friend);
      expect((await onNode(nb, () => friend("GET", "/api/sync/conflicts"))).notes, "a member who may read the note sees it, and not the one they may not read")
        .toEqual([{ note_id: id, title: shown, parts: ["title"], shown: MARK }]);
      expect(await onNode(nb, () => friend("POST", `/api/sync/conflicts/${id}/keep-shown`, {}).then(() => "kept", (e: Error) => e.message)), "and may not choose: it is a write")
        .toMatch(/→ 403/);
      expect(await titleHeads(b, id), "the refused choice wrote nothing").toBe(1);
      await onNode(nb, () => b.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {}));
      await onNode(nb, () => b.call("POST", `/api/sync/conflicts/${hidden}/keep-shown`, {}));
      expect(await conflicts(b)).toEqual([]);
      expect(await titleHeads(b, id)).toBe(0);
      await settleBoth(a, b);
      for (const p of [a, b]) {
        expect(await conflicts(p), p.name).toEqual([]);
        expect(await titleHeads(p, id), p.name).toBe(0);
        expect(await titleOf(p, id), p.name).toBe(shown);
      }
      // the choice is an event in the note's history (one, by the person), not a change of what the note shows
      const events = await onNode(nb, async () => (await q<{ t: string; a: string }>(`SELECT event_type AS t, actor_type AS a FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_VERSION_CHOSEN'`, [id])).rows);
      expect(events).toEqual([{ t: "NODE_VERSION_CHOSEN", a: "user" }]);
      await expectSame(a, b);
      for (const [x, y] of [[a, b], [b, a]] as const) expect((await resendAll(x, y)).stored).toBe(0);
    } finally { for (const n of [na, nb]) await n.close().catch(() => undefined); }
  }, 300_000);
});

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
const LINE = "- [ ] buy quetzalmilk {task}";
/** BASE with paragraphs nobody changes between the first and the second: a change to the first stays its own hunk. */
const SPREAD = BASE.replace("First paragraph.\n", "First paragraph.\n\nAn unchanged paragraph.\n\nAnother.\n");
/** A person's save of `text` on `p` made from `base`, with the base on the stamp as the writer records it (`meta.base`, bodyShownView's `save`): the heads
 *  then merge. With `recordBase` false the stamp names a text no node holds: there is no base both were written from, 'needs-decision'. */
async function save(p: Peer, id: string, text: string, base: string, recordBase = true): Promise<void> {
  await onNode(p.node, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
  await onNode(p.node, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`,
    [p.ws, id, sha256Hex(recordBase ? base : `a text no node holds, written on ${p.name}`)]));
}
const loaded = async (p: Peer, id: string) => (await onNode(p.node, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const kindOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "none");
const bodyHeads = (p: Peer, id: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field IN ('body', 'places')`, [p.ws, id])).rows[0]!.n));
const keep = (p: Peer, id: string) => onNode(p.node, () => p.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {})) as Promise<{ kept: number }>;
const live = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ live: boolean }>(`SELECT deleted_at IS NULL AS live FROM content_nodes WHERE id = $1`, [id])).rows[0]?.live ?? false);

/** Two nodes holding one note made on A with BASE; B writes first (older: its head loses), then A (its head wins); exchanged both ways. */
async function twoHeads(b: (base: string) => string, a: (base: string) => string, recordBase = true, base = BASE): Promise<{ a: Peer; b: Peer; id: string }> {
  const [pa, pb] = (await threePeers(open)) as unknown as [Peer, Peer];
  const made = await onNode(pa.node, () => pa.call("POST", "/api/nodes", { title: "Plan", markdown: base, space_id: pa.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(pa, pb);
  await save(pb, id, b(base), base, recordBase);
  await new Promise((r) => setTimeout(r, 5));
  await save(pa, id, a(base), base, recordBase);
  await exchange(pb, pa);
  await exchange(pa, pb);
  return { a: pa, b: pb, id };
}

describe.skipIf(!isTestDb)("a body the note shows merged: the list and keeping the shown version read the text the note shows", () => {
  it("merged (different paragraphs): not listed, nothing to keep, and the line only the losing head has stays shown", async () => {
    const { a, b, id } = await twoHeads((t) => t.replace("Second paragraph.", `Second paragraph.\n\n${LINE}`), (t) => t.replace("First paragraph.", "First, by A."));
    for (const p of [a, b]) {
      expect(await kindOf(p, id), p.name).toBe("merged");
      expect(await conflicts(p), `${p.name}: a clean merge is no conflict`).toEqual([]);
    }
    const shownBefore = await loaded(b, id);
    expect(shownBefore).toContain(LINE);
    expect(shownBefore).toContain("First, by A.");
    expect(await keep(b, id), "nothing to choose: the merged body is not written").toEqual({ kept: 0 });
    expect(await loaded(b, id)).toBe(shownBefore);
    expect(await kindOf(b, id)).toBe("merged");
  }, 600_000);

  it("conflict (the same paragraph): listed; keeping it writes the text the note shows (the losing head's change elsewhere stays), the heads end", async () => {
    // both change the second paragraph (A's, newer, shows there); only B (losing) changes the first and adds a task line under it
    const { a, b, id } = await twoHeads(
      (t) => t.replace("First paragraph.", `First, by B.\n\n${LINE}`).replace("Second paragraph.", "Second, by B."),
      (t) => t.replace("Second paragraph.", "Second, by A.").replace("Third paragraph.", "Third, by A."), true, SPREAD);
    for (const p of [a, b]) {
      expect(await kindOf(p, id), p.name).toBe("conflict");
      expect((await conflicts(p)).map((n) => (n as { note_id: string; parts: string[] })), p.name).toEqual([expect.objectContaining({ note_id: id, parts: ["text"] })]);
    }
    const shownBefore = await loaded(b, id);
    expect(shownBefore).toBe(`# Plan\n\nFirst, by B.\n\n${LINE}\n\nAn unchanged paragraph.\n\nAnother.\n\nSecond, by A.\n\nThird, by A.\n`);
    const storedBefore = await onNode(b.node, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m);
    expect(shownBefore, "the view is not the winning head: keeping the winning head would drop what it shows of the other").not.toBe(storedBefore);
    const task = await onNode(b.node, async () => (await q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id])).rows.map((r) => r.t));
    expect(task).toHaveLength(1);
    const versions = () => onNode(b.node, async () => ({
      misses: (await q<{ n: string }>(`SELECT version_misses::text AS n FROM sync_clock WHERE workspace_id = $1`, [b.ws])).rows[0]?.n ?? "0",
      hashes: (await q<{ h: string }>(`SELECT content_hash AS h FROM note_versions WHERE note_id = $1 AND unit = 'body' ORDER BY ordinal`, [id])).rows.map((r) => r.h),
    }));
    const versionsBefore = await versions();
    const kept = await keep(b, id);
    expect(kept.kept).toBeGreaterThan(0);
    expect(await loaded(b, id), "the note shows what it showed before").toBe(shownBefore);
    const versionsAfter = await versions();
    expect(versionsAfter.misses, "the text it writes is minted as a version (no version miss)").toBe(versionsBefore.misses);
    expect(versionsAfter.hashes.slice(versionsBefore.hashes.length), "one new body version: the text kept").toEqual([sha256Hex(shownBefore)]);
    // its edit (migration 307, services/bodyEdits.ts): worked out from a version B holds (the shown text is no version: its latest), exact, none missed
    const edit = await onNode(b.node, async () => (await q<{ source: string; lands: string; parent_by: string; misses: string }>(
      `SELECT e.source, e.lands, e.parent_by, (SELECT body_edit_misses::text FROM sync_clock WHERE workspace_id = $2) AS misses
         FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.version_key = e.version_key
        WHERE e.note_id = $1 AND v.content_hash = $3`, [id, b.ws, sha256Hex(shownBefore)])).rows);
    expect(edit).toEqual([{ source: "derived", lands: "exact", parent_by: expect.stringMatching(/^(hash|latest)$/), misses: "0" }]);
    expect(await kindOf(b, id)).toBe("none");
    expect(await bodyHeads(b, id)).toBe(0);
    expect(await conflicts(b)).toEqual([]);
    for (const t of task) expect(await live(b, t), "the task of a line it shows is not sent to the trash").toBe(true);
    await exchange(b, a);
    expect(await loaded(a, id), "the choice reaches A: the same text").toBe(shownBefore);
    expect(await conflicts(a)).toEqual([]);
  }, 600_000);

  it("needs-decision (no base both were written from): listed; keeping it shows the same text after", async () => {
    trace.lost = true;
    const { a, b, id } = await twoHeads((t) => t.replace("Second paragraph.", "Second, by B."), (t) => t.replace("First paragraph.", "First, by A."), false);
    for (const p of [a, b]) {
      expect(await kindOf(p, id), p.name).toBe("needs-decision");
      expect((await conflicts(p)).map((n) => (n as { note_id: string }).note_id), p.name).toEqual([id]);
    }
    const shownBefore = await loaded(a, id);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    expect(await loaded(a, id)).toBe(shownBefore);
    expect(await kindOf(a, id)).toBe("none");
    expect(await conflicts(a)).toEqual([]);
  }, 600_000);
});
