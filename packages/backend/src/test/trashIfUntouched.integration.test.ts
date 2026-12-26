// DELETE /api/nodes/:id?untouched=1 (services/nodeTrash.ts trashIfUntouched): a note just started is taken back only while nobody
// has put anything on it. The page that asks can be behind the server (words another device or a live-editing room has just
// stored: owner report 2026-12-26), so the server judges it.
// SAFETY: a space of its own in a migrated `_test` database; nothing shared is touched.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { makeCaller } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

describe.skipIf(!isTestDb)("a note is taken back only while untouched", () => {
  let owner: ActorCtx, stranger: ActorCtx, space: string, call: ReturnType<typeof makeCaller>;
  beforeAll(async () => {
    const ws = await getWorkspaceId();
    owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    stranger = await persistActor(ws, { id: "", name: "Stranger", role: "member", type: "human" });
    space = await makeSpace(ws, `Untouched ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
    call = makeCaller(owner);
  });
  const start = async (parent?: string): Promise<string> =>
    (await call("POST", "/api/nodes", { id: randomUUID(), title: "2026-12-26", markdown: "", space_id: space, ...(parent ? { parent_id: parent } : {}) })).id;
  const isLive = async (id: string) => (await q<{ live: boolean }>(`SELECT deleted_at IS NULL AS live FROM content_nodes WHERE id = $1`, [id])).rows[0]!.live;
  const takeBack = (id: string) => call("DELETE", `/api/nodes/${id}?untouched=1`);

  it("nothing but its creation: it goes to the trash", async () => {
    const id = await start();
    expect(await takeBack(id)).toEqual({ deleted: true });
    expect(await isLive(id)).toBe(false);
  });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ["words", (id) => call("PATCH", `/api/nodes/${id}`, { markdown: "今天\n" })],
    ["words that were taken out again", async (id) => { await call("PATCH", `/api/nodes/${id}`, { markdown: "今天\n" }); await call("PATCH", `/api/nodes/${id}`, { markdown: "" }); }],
    ["a field", (id) => call("PUT", `/api/nodes/${id}/attributes/mood`, { value: "3" })],
    ["a note under it", (id) => start(id)],
  ])("%s on it: it stays", async (_what, touch) => {
    const id = await start();
    await touch(id);
    expect(await takeBack(id)).toEqual({ deleted: false });
    expect(await isLive(id)).toBe(true);
  });

  it("someone who may not see the note is told nothing about it", async () => {
    const id = await start();
    const answer = (path: string) => makeCaller(stranger)("DELETE", path).then(() => "deleted", (error: Error) => error.message.split(" → ")[1]);
    const plain = await answer(`/api/nodes/${id}`);
    expect(plain).not.toBe("deleted");
    expect(await answer(`/api/nodes/${id}?untouched=1`)).toBe(plain);
    expect(await isLive(id)).toBe(true);
  });
});
