// Notes at the edge of the body cap (@onden/markdown NODE_MARKDOWN_MAX) edited on two devices apart: the two agree, nobody's words are lost, the note can still be
// saved (also when the two together are over the cap: any save that does not make it longer), and what is written after it still travels. SAFETY: node databases (a PGlite each), closed after each test.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { NODE_MARKDOWN_MAX } from "@onden/markdown";
import type { NoteConflictView } from "@onden/contract";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import { createBlockLink } from "../services/blockLinks.js";
import type { ActorCtx } from "../types.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { expectSame, manyPeers, settleOver, type Peer } from "./helpers/stampedBundleWorld.js";

registerShippedModules();
const SLOW = 180_000;
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("notes at the body cap, two devices", () => {
  /** Many short paragraphs, 500 to 600 characters under the cap. */
  const nearCap = () => {
    const paragraphs: string[] = [];
    for (let n = 0, size = 0; size + 110 < NODE_MARKDOWN_MAX - 600; n++) { const t = `${n} ${"長".repeat(96)}`.slice(0, 98); paragraphs.push(t); size += t.length + 2; }
    return paragraphs.join("\n\n");
  };
  /** Two devices with one note near the cap, each adding a paragraph apart; `past`: characters the two together stand over it (null: each fills it alone). */
  const apart = async (past: number | null) => {
    const [a, b] = await manyPeers(open, 2) as [Peer, Peer];
    const id = randomUUID();
    const base = nearCap();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id, title: "Long", markdown: base, space_id: a.space }));
    const both = [[a, b], [b, a]] as const;
    await settleOver(both);
    const room = NODE_MARKDOWN_MAX - base.length - 2;
    const half = Math.floor(room / 2) - 1;
    const sizes = past === null ? [room, room] : [half, room - half - 2 + past];
    const words = (mark: string, size: number) => mark + "w".repeat(size - mark.length);
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: `${words("FROM-A ", sizes[0]!)}\n\n${base}` }));
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: `${base}\n\n${words("FROM-B ", sizes[1]!)}` }));
    await settleOver(both);
    await expectSame(a, b, "after both edits");
    return { a, b, id, both };
  };
  const edges = async (past: number | null) => {
    const { a, b, id, both } = await apart(past);
    // what each device shows of the note (its two versions merged when they can be: services/shownBody.ts), and what it holds of the versions
    const held = await Promise.all([a, b].map((p) => onNode(p.node, async () => ({
      shown: String(((await p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown),
      kind: (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "one version",
      versions: (await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE table_name = 'content_nodes' AND field = 'body' AND row_key LIKE '%' || $1 || '%'`, [id])).rows[0]!.n,
    }))));
    const kept = held.map((h) => ({ kind: h.kind, versions: h.versions, length: h.shown.length, a: h.shown.includes("FROM-A "), b: h.shown.includes("FROM-B ") }));
    // both sides' words are shown, or the note says it holds two versions
    for (const k of kept) expect((k.a && k.b) || k.kind === "conflict" || Number(k.versions) > 1).toBe(true);
    // later writes still travel
    const later = randomUUID();
    await onNode(b.node, () => b.call("POST", "/api/nodes", { id: later, title: "Written after", markdown: "x", space_id: b.space }));
    await settleOver(both);
    expect(await onNode(a.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [later])).rows.length)).toBe(1);
    // the person goes on writing in the note as the screen shows it: a small change is saved
    const base_markdown = held[0]!.shown;
    const saved = await onNode(a.node, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: base_markdown.replace("5 長", "5 改"), base_markdown }).then(() => "saved", (e: Error) => String(e.message).slice(0, 300)));
    expect(saved).toBe("saved");
    if (past === 0) expect(kept.map((k) => k.length <= NODE_MARKDOWN_MAX)).toEqual([true, true]);
    else {
      // over the cap it may not get longer, and may be cut down
      const now = await onNode(a.node, async () => String(((await a.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown));
      const patch = (markdown: string) => onNode(a.node, () => a.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: now }).then(() => "saved", (e: Error) => String(e.message)));
      expect(now.length).toBeGreaterThan(NODE_MARKDOWN_MAX);
      expect(await patch(`${now}!`)).toContain("400");
      expect(await patch(now.slice(1))).toBe("saved");
    }
  };
  // an anchor past the cap is not one another device takes (spine/stampedMerge/anchorUnit.ts): making one would hold back everything written after it
  it("a note restored over the cap, linked at its last paragraph: no anchor is made past the cap and later writes still travel", async () => {
    const { a, b, both } = await apart(60);
    const restored = await onNode(a.node, async () => {
      const app = new Hono<{ Variables: { actor: ActorCtx } }>();
      app.onError(apiOnError);
      app.use("*", async (c, next) => { c.set("actor", a.owner); await next(); });
      app.route("/api/backup", backupRouter);
      const zip = new Uint8Array(await (await app.request("/api/backup/full.zip")).arrayBuffer());
      const space = await makeSpace(a.ws, "Restored", [{ id: a.owner.id, permission: "edit" }]);
      const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: zip });
      const res = await applyAndWait(app, ((await up.json()) as { upload_id: string }).upload_id, space, "empty");
      expect(res.status, await res.clone().text()).toBe(200);
      const note = (await q<{ id: string; markdown: string }>(`SELECT id::text, markdown FROM content_nodes WHERE space_id = $1 AND title = 'Long'`, [space])).rows[0]!;
      expect(note.markdown.length).toBeGreaterThan(NODE_MARKDOWN_MAX);
      const at = note.markdown.lastIndexOf("\n\n") + 2;
      const link = await createBlockLink({ workspaceId: a.ws, actor: a.owner, targetNoteId: note.id, sourceNoteId: note.id, at, seenText: note.markdown.slice(at, at + 20) })
        .then(() => "linked", (e: Error) => e.message);
      return { id: note.id, link };
    });
    const later = randomUUID();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: later, title: "Written after", markdown: "x", space_id: a.space }));
    await settleOver(both);
    expect(await onNode(b.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [later])).rows.length)).toBe(1);
    expect(restored.link).toBe("nothing to link at that place");
  }, SLOW);
  it("both add a paragraph, together exactly at the cap", () => edges(0), SLOW);
  it("over the cap once merged, with one paragraph changed by both: keeping what is shown is accepted", async () => {
    const [a, b] = await manyPeers(open, 2) as [Peer, Peer];
    const id = randomUUID();
    const base = `${nearCap()}\n\nmiddle\n\nend`;
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id, title: "Long", markdown: base, space_id: a.space }));
    const both = [[a, b], [b, a]] as const;
    await settleOver(both);
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: `${"A".repeat(400)}\n\n${base.replace("middle", "rewritten on one device")}`, base_markdown: base }));
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: `${base.replace("middle", "something else entirely")}\n\n${"B".repeat(400)}`, base_markdown: base }));
    await settleOver(both);
    const view = await onNode(a.node, () => a.call("GET", `/api/sync/conflicts/${id}`)) as NoteConflictView;
    expect(view.parts.length).toBeGreaterThan(0);
    expect(view.current.text.length).toBeGreaterThan(NODE_MARKDOWN_MAX);
    await onNode(a.node, () => a.call("POST", `/api/sync/conflicts/${id}/resolve`, { token: view.token, choice: "keep" }));
    const after = await onNode(a.node, () => a.call("GET", `/api/nodes/${id}`)) as { markdown: string };
    expect(after.markdown).toBe(view.current.text);
  }, SLOW);
  it("both add a paragraph, together one character over the cap (each fits alone)", () => edges(1), SLOW);
  it("both add a paragraph that alone fills the note to the cap", () => edges(null), SLOW);
});
