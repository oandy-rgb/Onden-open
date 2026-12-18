// MEASUREMENT (2026-11-18, no behaviour change): two devices of one person each give the same note a whiteboard tab,
// then both have synced — one tab or two? The client's `ensureWhiteboardTab` (frontend lib/whiteboardTab.ts) is "read the
// note's views; if none is a canvas, POST one" and viewWriter.create is refused offline (lib/data/viewWriter.ts: "needs
// a connection"), so the only way for both devices to create is two ONLINE devices that both read "no tab" before
// either create lands. This test makes exactly those server calls in that order, through the routes.
//
// Result (measured here, PGlite): the SERVER refuses a second view with a name the note already has (409,
// TagViewNameConflictError in services/noteViews.ts). Two devices in the same language both name the tab "Canvas"
// (freeViewName(t("Canvas"), names)), so the second create is refused and the note ends with ONE tab. Two devices whose
// names differ (another interface language: the name is t("Canvas"); or the first tab was renamed before the second device
// created) both succeed and the note ends with TWO canvas tabs.
//
// This file asserts only what must hold either way (nothing drawn is lost, no server error, a tab exists); the tab
// count is printed, not asserted.
//
// Written rule looked for (docs/architecture/canvas-as-view.md, docs/agents/decisions-canvas.md): "有白板" = the note has a
// canvas view; "給筆記一個白板只有一條路: ensureWhiteboardTab (加分頁或取消隱藏)". Nothing says a note has AT MOST ONE canvas
// view (the sentence "每則筆記最多一個" is written for the 手寫 tab only). So the count is not asserted: the owner
// decides whether to add the rule. The drawing is not in the tab: cards are placements keyed by the NOTE (node_positions,
// surface = note id) and the pen layer is the note's `board_ink` attribute, so every tab shows the same board and
// removing a tab removes none of it.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { encodeInk, type InkDocument } from "@onden/markdown/ink";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import boardsRouter from "../routes/boards.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));

let person: ActorCtx = { id: "wb-person", name: "Person", role: "admin", type: "human" };
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", person); await next(); });
app.route("/api/nodes", nodesRouter);
app.route("/api/boards", boardsRouter);

const json = { "content-type": "application/json" };
type View = { id: string; name: string; layout: string; pin_order?: number };
const views = async (id: string) => ((await (await app.request(`/api/nodes/${id}/views`)).json()) as { views: View[] }).views;
/** What lib/whiteboardTab.ts ensureWhiteboardTab sends when the note has no canvas view (name from freeViewName("Canvas", names)). */
const createTab = (id: string, name: string, pinOrder: number) => app.request(`/api/nodes/${id}/views`, {
  method: "POST", headers: json, body: JSON.stringify({ name, layout: "canvas", visible_fields: [], pin_order: pinOrder }),
});
const attr = async (id: string, key: string) =>
  (await seedQ<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, key])).rows[0]?.value ?? null;
const drawing = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "s1", points: [[0, 0], [10, 10]], color: "#112233", size: 2, toolId: "pen" }] } as InkDocument);

describe.skipIf(!isTestDb)("two devices each give a note a whiteboard tab (DB, measurement)", () => {
  beforeAll(async () => {
    registerShippedModules();
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Whiteboard tab race',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    person = await persistActor(workspaceId, person);
  });

  async function boardNote(): Promise<{ note: string; card: string }> {
    const note = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Planning board',$2,'') RETURNING id::text`, [workspaceId, `wb-${randomUUID().slice(0, 8)}`])).rows[0]!.id;
    // The board before either tab: a card placed on the note's own surface, and the pen layer.
    const card = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','A card',$2,'') RETURNING id::text`, [workspaceId, `wb-card-${randomUUID().slice(0, 8)}`])).rows[0]!.id;
    expect((await app.request(`/api/boards/${note}`, { method: "PATCH", headers: json, body: JSON.stringify({ cards: { upsert: [{ nodeId: card, x: 10, y: 20 }] } }) })).status).toBe(200);
    expect((await app.request(`/api/nodes/${note}/attributes/board_ink`, { method: "PUT", headers: json, body: JSON.stringify({ value: drawing, value_type: "text" }) })).status).toBe(200);
    return { note, card };
  }
  const canvasTabs = async (note: string) => (await views(note)).filter((v) => v.layout === "canvas");
  async function expectBoardUntouched(note: string, card: string): Promise<void> {
    const board = (await (await app.request(`/api/boards/${note}`)).json()) as { cards: Array<{ nodeId: string; x: number; y: number }> };
    expect(board.cards).toEqual([expect.objectContaining({ nodeId: card, x: 10, y: 20 })]);
    expect(await attr(note, "board_ink")).toBe(drawing);
  }

  // Asserted: what must hold whatever the tab count turns out to be. NOT asserted: how many tabs (1 or 2) — no written
  // rule says "at most one canvas tab", so the count is only printed (the measurement above), never pinned.
  it.each([
    ["same name on both devices", "Canvas", "Canvas"],
    ["different names (another interface language, or a renamed first tab)", "Canvas", "白板"],
  ])("%s: no create fails with a server error, the note keeps a whiteboard tab, and the drawing survives creating and removing tabs", async (_label, name1, name2) => {
    const { note, card } = await boardNote();
    // Device 1 and device 2 both read the note's views: no canvas tab on either.
    const seen1 = await views(note);
    const seen2 = await views(note);
    expect([...seen1, ...seen2].some((v) => v.layout === "canvas")).toBe(false);
    const first = await createTab(note, name1, seen1.length);
    const second = await createTab(note, name2, seen2.length);
    const tabs = await canvasTabs(note);
    console.info(`[whiteboard tab race] ${_label}: device 1 create → ${first.status}, device 2 create → ${second.status}, canvas tabs: ${tabs.length}`);
    for (const r of [first, second]) expect([201, 409]).toContain(r.status);
    expect([first.status, second.status]).toContain(201);
    expect(tabs.length).toBeGreaterThanOrEqual(1);
    await expectBoardUntouched(note, card);
    // Removing a tab removes none of the board, whichever tab it is and however many there are.
    for (const tab of tabs) {
      expect((await app.request(`/api/nodes/${note}/views/${tab.id}`, { method: "DELETE" })).status).toBe(200);
      await expectBoardUntouched(note, card);
    }
    expect(await canvasTabs(note)).toHaveLength(0);
  }, 60_000);
});
