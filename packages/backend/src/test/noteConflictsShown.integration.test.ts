// The list of notes with two versions and "keep the version this device shows" over a body whose heads the note shows as one text (services/shownBody.ts,
// migration 255): a body the heads merged cleanly ('merged') is no conflict, so it is not listed; a body that is one ('conflict', 'needs-decision') is listed, and
// keeping it writes the text the note SHOWS, not the winning head (stampedMerge/README 「和另外兩張 PR 怎麼接」). Also pinned: what a person's delete of a task
// line does today on a merged note (refused while the anchors unit holds two heads; the note and the task are left as they were).
// Two nodes (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server).
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { sha256Hex } from "../utils.js";

registerShippedModules();

const open: RealNode[] = [];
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

describe.skipIf(!isTestDatabase())("notes with two versions over a shown body: merged is no conflict, keeping writes what the note shows", () => {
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
    const { a, b, id } = await twoPeersWithNote();
    await save(b, id, BASE.replace("Second paragraph.", "Second, by B."), BASE, "a base no node holds");
    await save(a, id, BASE.replace("First paragraph.", "First, by A."), BASE, "a base no node holds");
    await exchange(b, a);
    await exchange(a, b);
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
