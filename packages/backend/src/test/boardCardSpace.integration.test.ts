// Where a card may go (services/boardWrites.ts applyBoardChanges, the rule boardCardSpaceRefused in
// @onden/markdown/contract): a note in a personal space (「只有我」) does not go onto a board in another space; it is
// moved into the board's space first. Every writer of a board's cards goes through applyBoardChanges, so each is
// checked here: PATCH /api/boards/:id and a backup restore. Allowed controls: a shared note on a personal board, a
// personal note on its own space's board, any note on a tag's board, and a card already on a board (moved, removed).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";

let current = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => current }));
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import nodesRouter from "../routes/nodes.js";
import boardsRouter from "../routes/boards.js";
import { trashNode, purgeDeleted } from "../services/nodeTrash.js";
import type { RestoreJob } from "@onden/contract";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { waitForJob } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();

function app(actor: ActorCtx) {
  const hono = new Hono<{ Variables: { actor: ActorCtx } }>();
  hono.onError(apiOnError);
  hono.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  hono.route("/api/backup", backupRouter);
  hono.route("/api/nodes", nodesRouter);
  hono.route("/api/boards", boardsRouter);
  return hono;
}

describe.skipIf(!isTestDatabase())("a note of 「只有我」 does not go onto a board in another space", () => {
  let ws = "";
  let owner: ActorCtx;
  let personal = "";
  let shared = "";
  const send = (url: string, method: string, body: unknown = {}) =>
    app(owner).request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const note = async (title: string, spaceId: string) => {
    const res = await send("/api/nodes", "POST", { title: `${title} ${randomUUID()}`, markdown: "x\n", space_id: spaceId });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return ((await res.json()) as { id: string }).id;
  };
  const place = (boardId: string, cards: Array<{ nodeId: string; x?: number; y?: number; color?: string }>, remove: string[] = []) =>
    send(`/api/boards/${boardId}`, "PATCH", { cards: { upsert: cards, ...(remove.length ? { remove } : {}) } });
  const cardsOn = async (boardId: string) =>
    (await q<{ node_id: string; x: number }>(`SELECT node_id::text, x FROM node_positions WHERE workspace_id = $1 AND surface = $2 ORDER BY node_id`, [ws, boardId])).rows;
  const boardEvents = async (boardId: string) =>
    Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'CANVAS_UPDATED'`, [ws, boardId])).rows[0]!.n);

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ($1, $2) RETURNING id::text`, ["board-space", `board-space-${randomUUID()}`])).rows[0]!.id;
    current = ws;
    owner = await persistActor(ws, { id: "", name: "Owner", type: "human", role: "editor" });
    await setWorkspaceOwner(ws, owner.id);
    personal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [owner.id])).rows[0]!.id;
    shared = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
  });

  it("PATCH /api/boards refuses a private note on a shared board with board_space_mismatch, and writes nothing of the change", async () => {
    current = ws;
    const board = await note("Shared board", shared);
    const mine = await note("Mine", personal);
    const team = await note("Team", shared);
    const events = await boardEvents(board);
    const res = await place(board, [{ nodeId: team, x: 1, y: 1 }, { nodeId: mine, x: 2, y: 2 }]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "board_space_mismatch" });
    // The whole change is refused: not even the card that could go on.
    expect(await cardsOn(board)).toEqual([]);
    expect(await boardEvents(board)).toBe(events);
  });

  it("allows a shared note on a private board, a private note on its own space's board, and the same change without the private note", async () => {
    current = ws;
    const privateBoard = await note("Private board", personal);
    const sharedBoard = await note("Shared board", shared);
    const mine = await note("Mine", personal);
    const team = await note("Team", shared);
    expect((await place(privateBoard, [{ nodeId: team, x: 1, y: 1 }, { nodeId: mine, x: 2, y: 2 }])).status).toBe(200);
    expect((await cardsOn(privateBoard)).map((c) => c.node_id).sort()).toEqual([mine, team].sort());
    expect((await place(sharedBoard, [{ nodeId: team, x: 1, y: 1 }])).status).toBe(200);
    expect((await cardsOn(sharedBoard)).map((c) => c.node_id)).toEqual([team]);
  });

  it("a tag's board has no space and takes a private note", async () => {
    current = ws;
    const tag = await seedClassTag(ws, { name: `board-space-tag-${randomUUID()}` });
    const mine = await note("Mine", personal);
    expect((await place(tag.tagId, [{ nodeId: mine, x: 3, y: 4 }])).status).toBe(200);
    expect((await cardsOn(tag.tagId)).map((c) => c.node_id)).toEqual([mine]);
  });

  it("a card already on the board is not asked again: it can be moved and taken off", async () => {
    current = ws;
    const board = await note("Shared board", shared);
    const mine = await note("Mine", personal);
    // Placed before the rule (or by an older server): the row is there already.
    await seedQ(`INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, $2, 0, 0, $3)`, [mine, board, ws]);
    expect((await place(board, [{ nodeId: mine, x: 50, y: 60, color: "#22c55e" }])).status).toBe(200);
    expect((await cardsOn(board))[0]?.x).toBe(50);
    expect((await place(board, [], [mine])).status).toBe(200);
    expect(await cardsOn(board)).toEqual([]);
    // Taken off, it is a new card again: refused.
    expect((await place(board, [{ nodeId: mine, x: 1, y: 1 }])).status).toBe(409);
  });

  it("a change that names a private note without a place (no x and y) creates nothing and is not refused", async () => {
    current = ws;
    const board = await note("Shared board", shared);
    const mine = await note("Mine", personal);
    expect((await place(board, [{ nodeId: mine, color: "#22c55e" }])).status).toBe(200);
    expect(await cardsOn(board)).toEqual([]);
  });

  it("a backup restore leaves a card off a board in another space and counts it as skipped; the restore still finishes", async () => {
    current = ws;
    const board = await note("Kept board", shared);
    const card = await note("Card", shared);
    expect((await place(board, [{ nodeId: card, x: 5, y: 6 }])).status).toBe(200);
    const zip = Buffer.from(await (await app(owner).request("/api/backup/full.zip")).arrayBuffer());
    // The card is gone for good: the restore makes it again, in the space it restores into (「只有我」),
    // while the board is the same as in the backup and stays where it is (the shared space).
    await trashNode(owner, ws, card);
    await purgeDeleted(owner, ws, card, { expected: null });
    const up = await app(owner).request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
    const started = await send(`/api/backup/restore/${uploadId}/apply`, "POST", { space_id: personal, mode: "merge" });
    expect(started.status, await started.clone().text()).toBeLessThan(300);
    const job = await waitForJob(app(owner), ((await started.json()) as { job: RestoreJob }).job);
    expect(job.status, JSON.stringify(job)).toBe("done");
    const restored = (await q<{ space_id: string }>(`SELECT space_id::text FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [card])).rows[0];
    expect(restored?.space_id).toBe(personal);
    expect((await q<{ space_id: string }>(`SELECT space_id::text FROM content_nodes WHERE id = $1`, [board])).rows[0]?.space_id).toBe(shared);
    expect(await cardsOn(board)).toEqual([]);
    expect(job.result?.skipped.positions).toBe(1);
  });

  it("a workspace move leaves off only the 「只有我」 card of a shared board: the shared card and the board's sections come back", async () => {
    current = ws;
    const board = await note("Moved board", shared);
    const team = await note("Team card", shared);
    const mine = await note("Mine card", personal);
    const sectioned = await send(`/api/boards/${board}`, "PATCH", {
      cards: { upsert: [{ nodeId: team, x: 7, y: 8 }] },
      sections: { upsert: [{ id: "s1", title: "Group A", x: 0, y: 0, width: 500, height: 400 }] },
    });
    expect(sectioned.status).toBe(200);
    // Placed before the rule: on the board already, so the backup holds it.
    await seedQ(`INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, $2, 1, 2, $3)`, [mine, board, ws]);
    const zip = Buffer.from(await (await app(owner).request("/api/backup/full.zip")).arrayBuffer());

    const target = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ($1, $2) RETURNING id::text`, ["board-space-move", `board-space-move-${randomUUID()}`])).rows[0]!.id;
    current = target;
    const mover = await persistActor(target, { id: "", name: "Mover", type: "human", role: "editor" });
    await setWorkspaceOwner(target, mover.id);
    const moverPersonal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [mover.id])).rows[0]!.id;
    const up = await app(mover).request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
    const started = await app(mover).request(`/api/backup/restore/${uploadId}/apply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ space_id: moverPersonal, mode: "workspace" }) });
    expect(started.status, await started.clone().text()).toBeLessThan(300);
    const job = await waitForJob(app(mover), ((await started.json()) as { job: RestoreJob }).job);
    expect(job.status, JSON.stringify(job)).toBe("done");

    const byTitle = async (prefix: string) => (await q<{ id: string; kind: string }>(
      `SELECT n.id::text, s.kind FROM content_nodes n JOIN spaces s ON s.id = n.space_id WHERE n.workspace_id = $1 AND n.title LIKE $2 AND n.deleted_at IS NULL`, [target, `${prefix}%`])).rows;
    const [movedBoard] = await byTitle("Moved board");
    const [movedTeam] = await byTitle("Team card");
    const [movedMine] = await byTitle("Mine card");
    // Each note is back in its own kind of space, so the one slice holds both kinds of card.
    expect([movedBoard?.kind, movedTeam?.kind, movedMine?.kind]).toEqual(["shared", "shared", "personal"]);
    const movedCards = (await q<{ node_id: string }>(`SELECT node_id::text FROM node_positions WHERE workspace_id = $1 AND surface = $2`, [target, movedBoard!.id])).rows;
    expect(movedCards.map((c) => c.node_id)).toEqual([movedTeam!.id]);
    const restored = (await (await app(mover).request(`/api/boards/${movedBoard!.id}`)).json()) as { sections: Array<{ id: string; title?: string }> };
    expect(restored.sections).toEqual([expect.objectContaining({ id: "s1", title: "Group A" })]);
    expect(job.result?.skipped.positions).toBe(1);
  });
});
