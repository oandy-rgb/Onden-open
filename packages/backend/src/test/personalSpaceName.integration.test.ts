// A person's own space (「只有我」): they may name it, it can never be deleted, and the space list says
// whether they are the only one in it (what the app's lock and wording ask, instead of the space's kind).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { q, getWorkspaceId } from "../db.js";
import spacesRouter from "../routes/spaces.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import type { ActorCtx } from "../types.js";

describe.skipIf(!isTestDatabase())("a personal space", () => {
  const stamp = Date.now();
  let WS = "";
  let currentActor: ActorCtx | null = null;
  let owner: ActorCtx, member: ActorCtx;
  let mine = "";

  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
  app.route("/api/spaces", spacesRouter);
  const call = (actor: ActorCtx, method: string, path: string, body?: unknown) => {
    currentActor = actor;
    return app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const listed = async (actor: ActorCtx) =>
    ((await (await call(actor, "GET", "/api/spaces")).json()) as { spaces: Array<{ id: string; name: string; only_me: boolean }> }).spaces;
  const row = async (actor: ActorCtx, id: string) => (await listed(actor)).find((s) => s.id === id)!;

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    WS = await getWorkspaceId();
    owner = await persistActor(WS, { id: "", name: `ps-owner-${stamp}`, role: "admin", type: "human" });
    member = await persistActor(WS, { id: "", name: `ps-member-${stamp}`, role: "editor", type: "human" });
    await setWorkspaceOwner(WS, owner.id);
    mine = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id::text = $1 AND kind = 'personal'`, [member.id])).rows[0]!.id;
  });

  it("is listed as only mine, and a shared space is too only while nobody else is in it", async () => {
    expect(await row(member, mine)).toMatchObject({ only_me: true });
    const alone = await makeSpace(WS, `ps-alone-${stamp}`, [{ id: owner.id, permission: "edit" }]);
    const both = await makeSpace(WS, `ps-both-${stamp}`, [{ id: owner.id, permission: "edit" }, { id: member.id, permission: "view" }]);
    const nobody = await makeSpace(WS, `ps-nobody-${stamp}`, []);
    expect((await row(owner, alone)).only_me).toBe(true);
    expect((await row(owner, both)).only_me).toBe(false);
    expect((await row(member, both)).only_me).toBe(false);
    // Managed by the owner without being in it: not "only me".
    expect((await row(owner, nobody)).only_me).toBe(false);
  });

  it("is no longer only mine once somebody else is in it", async () => {
    await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'view')`, [mine, owner.id]);
    try {
      expect((await row(member, mine)).only_me).toBe(false);
    } finally {
      await seedQ(`DELETE FROM space_members WHERE space_id = $1 AND actor_id::text = $2`, [mine, owner.id]);
    }
  });

  it("can be renamed by its owner and nobody else", async () => {
    expect((await call(owner, "PATCH", `/api/spaces/${mine}`, { name: "別人改的" })).status).toBe(404);
    expect((await call(member, "PATCH", `/api/spaces/${mine}`, { name: "我的抽屜" })).status).toBeLessThan(300);
    expect((await row(member, mine)).name).toBe("我的抽屜");
  });

  it("takes its name back when its owner types one of the words the app calls it by", async () => {
    for (const typed of ["只有我", "Only me", "我的空間", "my space", "personal"]) {
      expect((await call(member, "PATCH", `/api/spaces/${mine}`, { name: "抽屜" })).status).toBeLessThan(300);
      expect((await call(member, "PATCH", `/api/spaces/${mine}`, { name: typed })).status, typed).toBeLessThan(300);
      expect((await row(member, mine)).name, typed).toBe("personal");
    }
    // A shared space may be called that: the words mean something only for a space of one's own.
    const team = await makeSpace(WS, `ps-team-${stamp}`, [{ id: owner.id, permission: "edit" }]);
    expect((await call(owner, "PATCH", `/api/spaces/${team}`, { name: "Only me" })).status).toBeLessThan(300);
    expect((await row(owner, team)).name).toBe("Only me");
  });

  it("cannot be deleted, by its owner or by the workspace owner", async () => {
    for (const actor of [member, owner]) {
      const res = await call(actor, "DELETE", `/api/spaces/${mine}`, {});
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe("not_deletable");
    }
    expect((await q(`SELECT 1 FROM spaces WHERE id = $1 AND deleted_at IS NULL`, [mine])).rows).toHaveLength(1);
  });
});
