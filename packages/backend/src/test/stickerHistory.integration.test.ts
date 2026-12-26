// The history of a note's placed stickers (`page_stickers`): an event names a value by its hash (services/eventLog/attributeSnapshot.ts), as a
// drawing's does, so a save of the same page does not copy every sticker into the log twice. What that must not cost: undoing a change, undoing
// an AI's change and taking back the losing side of two devices' edits all give back the exact stored text, also after the clean-up has run.
// An agent reading the note is not handed the stroke data.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { encodePageImages, PAGE_STICKERS_ATTRIBUTE } from "@onden/markdown/page-images";
import { q } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { getNodeTool } from "../services/agentTools/getNode.js";
import { revertAttributeConflict, setNodeAttribute } from "../services/attributeWrites.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { collectOrphanBlobs } from "../services/maintenance/prune.js";
import { createNote } from "../services/noteCreate.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

/** One sticker of `points` stroke points at `x`; its strokes are the bulk of the stored value. */
const stickers = (x: number, points = 2000) => encodePageImages({ v: 1, pages: { page: { images: [{ id: "k", x, y: 2, w: 100, h: 100, src: "", alt: "貓", updated_at: `2026-12-26T00:00:${String(x % 60).padStart(2, "0")}Z`,
  art: { v: 1, box: { w: 100, h: 100 }, ink: { strokes: [{ id: "s", points: Array.from({ length: points }, (_, i) => [i % 100, (i * 7) % 100]), color: "#15130d", size: 2, toolId: "pen" }], shapes: [] }, texts: [], images: [] } }] } } });

describe.skipIf(!isTestDatabase())("the history of placed stickers", { timeout: 60_000 }, () => {
  let ws = "";
  let solo: ActorCtx;
  let space = "";
  const stamp = randomUUID().slice(0, 8);
  const app = new Hono<{ Variables: { actor: ActorCtx } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", solo); await next(); });
  app.route("/api/nodes", nodesRouter);

  const note = async (title: string) => String((await createNote({ actor: solo, workspaceId: ws, title, markdown: "", spaceId: space, event: { uiContext: "test.sticker" } })).node.id);
  const save = async (id: string, value: string, base?: string) => {
    const res = await app.request(`/api/nodes/${id}/attributes/${PAGE_STICKERS_ATTRIBUTE}`, { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ value, value_type: "text", is_inheritable: false, ...(base === undefined ? {} : { base_value: base }) }) });
    expect(res.status).toBe(200);
  };
  const stored = async (id: string) => (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, PAGE_STICKERS_ATTRIBUTE])).rows[0]?.value;
  const lastEvent = async (id: string, type = "ATTRIBUTE_SET") => (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = $2 ORDER BY domain_events.id DESC LIMIT 1`, [id, type])).rows[0]!.id;
  const undo = async (eventId: string) => expect(await restoreEvent(eventId, { actor: solo, workspaceId: ws, cascade: false })).not.toHaveProperty("code");
  /** Ages every kept value past the clean-up's grace, then cleans up. */
  const cleanUp = async () => {
    for (const table of ["blobs", "ink_manifests", "ink_chunks"]) await seedQ(`UPDATE ${table} SET created_at = now() - interval '30 days'`);
    await collectOrphanBlobs();
  };

  beforeAll(async () => {
    ownWorkspace = ws = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('sticker history', $1) RETURNING id::text`, [`h-${stamp}`])).rows[0]!.id;
    solo = await persistActor(ws, { id: "", name: `Solo ${stamp}`, type: "human", role: "editor" });
    await setWorkspaceOwner(ws, solo.id);
    space = await makeSpace(ws, `H ${stamp}`, [{ id: solo.id, permission: "edit" }], { publish: false, external_ai: true, backup: true });
  });

  it("names the values in its events, so eleven saves of a page do not copy the stickers into the log", async () => {
    const id = await note(`eleven ${stamp}`);
    for (let x = 0; x < 11; x++) await save(id, stickers(x), x ? stickers(x - 1) : "");
    const { events, bytes } = (await q<{ events: number; bytes: number }>(
      `SELECT count(*)::int AS events, sum(octet_length(payload::text) + octet_length(tx_meta::text))::int AS bytes FROM domain_events WHERE target_id = $1 AND payload->>'key' = $2`,
      [id, PAGE_STICKERS_ATTRIBUTE])).rows[0]!;
    console.info(`eleven saves of ${stickers(0).length} characters: ${events} events, ${bytes} bytes`);
    expect(events).toBe(11);
    expect(bytes).toBeLessThan(11 * 1000);
  });

  for (const [size, points] of [["a small page", 2000], ["a page stored in chunks", 30000]] as const) {
    it(`undoes a change, a removal and an AI's change to the exact text, after the clean-up: ${size}`, async () => {
      const id = await note(`${size} ${stamp}`);
      const [a, b] = [stickers(1, points), stickers(2, points)];
      await save(id, a);
      await save(id, b, a);
      await cleanUp();
      await undo(await lastEvent(id));
      expect(await stored(id)).toBe(a);

      const ai = await persistActor(ws, { id: "", name: `AI ${size} ${stamp}`, type: "agent", role: "editor" });
      await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [space, ai.id]);
      await setNodeAttribute({ workspaceId: ws, actor: ai, nodeId: id, attribute: { key: PAGE_STICKERS_ATTRIBUTE, value: b, value_type: "text" } });
      await cleanUp();
      await undo(await lastEvent(id));
      expect(await stored(id)).toBe(a);

      expect((await app.request(`/api/nodes/${id}/attributes/${PAGE_STICKERS_ATTRIBUTE}`, { method: "DELETE" })).status).toBeLessThan(300);
      await cleanUp();
      await undo(await lastEvent(id, "ATTRIBUTE_DELETED"));
      expect(await stored(id)).toBe(a);
    });
  }

  it("takes back the side that lost when two devices moved the same sticker", async () => {
    const id = await note(`conflict ${stamp}`);
    const [first, theirs, mine] = [stickers(1), stickers(2), stickers(3)];
    await save(id, first);
    await save(id, theirs, first);
    await save(id, mine, first);
    const conflict = await lastEvent(id, "ATTRIBUTE_CONFLICT");
    await cleanUp();
    await revertAttributeConflict({ workspaceId: ws, actor: solo, eventId: conflict });
    expect(await stored(id)).toBe(theirs);
  });

  it("is not handed to an agent reading the note", async () => {
    const id = await note(`read ${stamp}`);
    await save(id, stickers(1));
    const read = await getNodeTool.handler({ id } as never, { workspaceId: ws, actor: solo } as never);
    expect(read!.attributes.map((a) => a.key)).not.toContain(PAGE_STICKERS_ATTRIBUTE);
  });
});
