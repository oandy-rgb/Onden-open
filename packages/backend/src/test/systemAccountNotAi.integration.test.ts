// The built-in System account is stored with type 'agent', but it is not an AI (spine/spaceAccess.ts realAiSql). The rule
// "an AI reads a space only as its member" must not take it for one: the upgrade keeps it in its own spaces, a space with only
// it in has no AI, and an older app switching 「AI 可以讀」 off does not move it out.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace; the migration replay runs
// inside a transaction that is rolled back.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pool, q, withTransaction } from "../db.js";
import { aiReadable } from "../services/harness/index.js";
import { spacesForActor, updateSpace } from "../services/spaces.js";
import { spaceAccess } from "../spine/spaceAccess.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newNote, standardWorld } from "./helpers/sessionWorld.js";
import { letAiIn, makeSpace } from "./helpers/spaceFixtures.js";
import { nativeOwnerActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

afterAll(async () => { await pool.end(); });

const migration364 = (): string[] =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../db/migrations/364_ai_reads_as_member.sql"), "utf8")
    .split("\n").filter((line) => !line.startsWith("--")).join("\n")
    .split(";").map((statement) => statement.trim()).filter(Boolean);

class RolledBack extends Error {}

describe.skipIf(!isTestDatabase())("the built-in account is not an AI", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let system: ActorCtx;
  let onlySystem = "";
  let note = "";

  beforeAll(async () => {
    w = await standardWorld("system-not-ai");
    ownWorkspace = w.ws;
    system = await nativeOwnerActor(w.ws);
    // A shared space as main creates it (「AI 可以讀」 off), with the built-in account and the owner in it, and no AI.
    onlySystem = await makeSpace(w.ws, "only the built-in account", [{ id: w.owner.id }, { id: system.id }],
      { publish: false, external_ai: false, backup: true });
    note = await newNote(w.ws, "in a space with no AI", onlySystem);
  });

  afterAll(async () => { if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]); });

  it("after the upgrade it still reads and writes a shared space whose old switch was off; a real AI there is taken out", async () => {
    const closed = await makeSpace(w.ws, "closed before the upgrade", [{ id: system.id }], { publish: false, external_ai: false, backup: true });
    const realAi = await letAiIn(w.ws, closed);
    const after = await withTransaction(async () => {
      for (const statement of migration364()) await q(statement);
      const access = await spaceAccess(system, closed);
      const aiStill = (await q(`SELECT 1 FROM space_members WHERE space_id = $1 AND actor_id = $2`, [closed, realAi])).rows.length;
      throw Object.assign(new RolledBack(), { access, aiStill });
    }).catch((e: unknown) => { if (e instanceof RolledBack) return e as RolledBack & { access: unknown; aiStill: number }; throw e; });
    expect(after.access).toMatchObject({ read: true, write: true });
    expect(after.aiStill).toBe(0);
  });

  it("a space with only the built-in account in it has no AI: not listed as having one, and nothing there is sent to a model", async () => {
    const row = (await spacesForActor(w.owner.ctx, w.ws)).find((s) => s.id === onlySystem)!;
    expect(row.has_ai).toBe(false);
    for (const actor of [w.owner.ctx, system]) expect((await aiReadable(w.ws, actor)).allowed.has(note)).toBe(false);
  });

  it("an older app switching 「AI 可以讀」 off does not take the built-in account out of the space", async () => {
    // Its own space: the tests run in random order and this one writes.
    const space = await makeSpace(w.ws, "switched off by an older app", [{ id: w.owner.id }, { id: system.id }], { publish: false, backup: true });
    const realAi = await letAiIn(w.ws, space);
    await updateSpace(w.owner.ctx, w.ws, space, { capabilities: { external_ai: false } });
    expect(await spaceAccess(system, space)).toMatchObject({ read: true, write: true });
    expect((await q(`SELECT 1 FROM space_members WHERE space_id = $1 AND actor_id = $2`, [space, realAi])).rows).toHaveLength(0);
  });
});
