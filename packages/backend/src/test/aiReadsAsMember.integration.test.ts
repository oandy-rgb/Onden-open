// Whether an AI reads a space is one fact: it is a member (spine/spaceAccess.ts). There is no space switch any more, so the
// edges it used to hold are held by membership: a person's own notes are never sent to a model, and a key made for a
// person reads only where an AI was let in.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { aiReadable } from "../services/harness/index.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { spaceReadableNodeIds } from "../spine/spaceScope.js";
import { agentCanWriteSpace } from "../services/agentSessions.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newNote, standardWorld } from "./helpers/sessionWorld.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("an AI reads a space only as its member", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let agentId = "";
  let ai: ActorCtx, personKey: ActorCtx;
  const notes = { withAi: "", withoutAi: "", personal: "" };
  let spaces = { withAi: "", withoutAi: "", personal: "" };

  const keyOf = async (actorId: string) => (await resolveBearerActor(
    (await createToken(actorId, { access: "write", allowedTools: null, expiresAt: null, issuedBy: w.owner.id, sessionId: null })).plaintext, w.ws))!;

  beforeAll(async () => {
    w = await standardWorld("ai-reads-as-member");
    ownWorkspace = w.ws;
    agentId = randomUUID();
    await q(`INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Helper AI', 'agent')`, [agentId, w.ws]);
    // The value an older version left behind: it is not read, whatever it says.
    const withAi = await makeSpace(w.ws, "with AI", [{ id: w.owner.id }, { id: agentId }], { publish: false, external_ai: false, backup: true });
    const withoutAi = await makeSpace(w.ws, "without AI", [{ id: w.owner.id }], { publish: false, external_ai: true, backup: true });
    const personal = (await q<{ id: string }>(
      `UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}' WHERE kind = 'personal' AND owner_actor_id = $1 RETURNING id::text`,
      [w.owner.id])).rows[0]!.id;
    spaces = { withAi, withoutAi, personal };
    for (const key of ["withAi", "withoutAi", "personal"] as const) notes[key] = await newNote(w.ws, key, spaces[key]);
    ai = await keyOf(agentId);
    personKey = await keyOf(w.owner.id);
  });

  afterAll(async () => { if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]); });

  const seen = (ids: ReadonlySet<string>) => Object.entries(notes).filter(([, id]) => ids.has(id)).map(([name]) => name).sort();

  it("an AI's key reads the space the AI is in, and no other", async () => {
    expect(seen(await spaceReadableNodeIds(ai, w.ws, "live"))).toEqual(["withAi"]);
    expect(await agentCanWriteSpace(agentId, spaces.withAi)).toBe(true);
    expect(await agentCanWriteSpace(agentId, spaces.withoutAi)).toBe(false);
  });

  it("a key made for a person reads only spaces an AI is in: never the person's own space", async () => {
    expect(seen(await spaceReadableNodeIds(personKey, w.ws, "live"))).toEqual(["withAi"]);
  });

  it("nothing of a space the answering AI is not in is sent to the model, though the person asking reads it", async () => {
    for (const actor of [ai, personKey, w.owner.ctx]) {
      expect(seen((await aiReadable(w.ws, actor)).allowed)).toEqual(["withAi"]);
    }
    // the person still reads all three themselves
    expect(seen((await aiReadable(w.ws, w.owner.ctx)).readable)).toEqual(["personal", "withAi", "withoutAi"]);
  });
});
