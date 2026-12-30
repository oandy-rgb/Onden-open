// What an AI may do is set per space (spine/aiWrite.ts; issue #3863): the space of what is WRITTEN decides, through the real
// tool surface with a connection code. Two shared spaces, the same AI in both: 「直接寫」 in one, 「建議」 in the other.
import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { callTool } from "../services/agentTools/index.js";
import { patchRole } from "../services/aiRoles.js";
import { setMember, moveToSpace, membershipEpoch } from "../services/spaces.js";
import { updateNode } from "../services/nodeUpdate.js";
import { claimSession, startSession } from "../services/agentSessions.js";
import { writesNoteDirectly } from "../spine/aiWrite.js";
import { setNodeAttribute } from "../services/attributeWrites.js";
import { AuthorityError } from "../spine/authority.js";
import { AI_DIRECT_EVENTS } from "../spine/aiDirectEvents.js";
import { assertWriteModeAllows, ScopeError } from "../spine/toolScope.js";
import type { ActorCtx } from "../types.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { makeSpace } from "./helpers/spaceFixtures.js";

const isTestDb = isTestDatabase();
afterAll(async () => { await pool.end(); });

async function twoSpaces(label: string) {
  const w = await agentWorld(label);
  const asked = await makeSpace(w.ws, `asked ${w.stamp}`, [{ id: w.owner.id, permission: "edit" }]);
  await setMember(w.owner, w.ws, asked, w.agent.id, "edit"); // joined: only suggests
  const code = await createToken(w.agent.id, { access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
  const ai = async () => (await resolveBearerActor(code.plaintext, w.ws))!;
  const run = async (name: string, args: unknown) => callTool(name, args, { actor: await ai(), workspaceId: w.ws });
  const edit = async (id: string, from: string, to: string) => run("updateNode", { id, markdown: to, base_markdown: from });
  const suggestions = async (id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_edit_suggestions WHERE node_id = $1`, [id])).rows[0]!.n;
  return { ...w, asked, code, ai, run, edit, suggestions };
}

describe.skipIf(!isTestDb)("an AI's way of writing, per space", () => {
  it("writes where it is set to write, and suggests where it is not", async () => {
    const w = await twoSpaces("aw-both");
    const direct = await w.note("a\n");
    const asked = await w.note("b\n", w.asked);
    await w.edit(direct, "a\n", "a2\n");
    await w.edit(asked, "b\n", "b2\n");
    expect(await w.body(direct)).toBe("a2\n");
    expect(await w.body(asked)).toBe("b\n");
    expect(await w.suggestions(direct)).toBe(0);
    expect(await w.suggestions(asked)).toBe(1);
    const spaces = (await w.run("listSpaces", {})) as { spaces: Array<{ id: string; permission: string }> };
    expect(Object.fromEntries(spaces.spaces.map((s) => [s.id, s.permission]))).toMatchObject({ [w.space]: "edit", [w.asked]: "suggest" });
  });

  it("a read-only connection code reads as writing nowhere directly", async () => {
    const w = await twoSpaces("aw-readonly");
    const code = await createToken(w.agent.id, { access: "read", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
    const { tokenScope } = (await resolveBearerActor(code.plaintext, w.ws))!;
    expect(tokenScope).toMatchObject({ writeMode: "suggest", directSpaceIds: [] });
  });

  it("claimed work routes a note outside its own space the way the write would be judged", async () => {
    const w = await twoSpaces("aw-work");
    await patchRole(w.ws, w.agent.id, { spaceWrite: { spaceId: w.asked, aiWrite: "apply" } }, { actor: w.owner });
    const home = await w.note(`@${w.handle} go`);
    const away = await w.note("b\n", w.asked);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId: home, target: { blockText: `@${w.handle} go` } });
    const claim = await claimSession(session.id, { actor: w.agent });
    const work = (await resolveBearerActor(claim.mcp.token, w.ws))!;
    expect(await writesNoteDirectly(work, home)).toBe(true);
    expect(await writesNoteDirectly(work, away)).toBe(false);
  });

  it("makes notes only where it writes directly", async () => {
    const w = await twoSpaces("aw-create");
    const inDirect = await w.note("p\n");
    const inAsked = await w.note("p\n", w.asked);
    await expect(w.run("createNode", { title: `c1 ${w.stamp}`, parent_id: inDirect })).resolves.toBeTruthy();
    await expect(w.run("createNode", { title: `c2 ${w.stamp}`, parent_id: inAsked })).rejects.toBeInstanceOf(ScopeError);
    expect((await q(`SELECT 1 FROM content_nodes WHERE title = $1`, [`c2 ${w.stamp}`])).rows).toHaveLength(0);
    expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'NODE_CREATED' AND payload::text LIKE $1`, [`%c2 ${w.stamp}%`])).rows).toHaveLength(0);
  });

  it("a write through the spine into a suggest space is refused whole, however it gets there", async () => {
    const w = await twoSpaces("aw-spine");
    const asked = await w.note("b\n", w.asked);
    await expect(updateNode(w.ws, asked, { markdown: "taken\n" }, { actor: await w.ai(), source: "agent", baseMarkdown: "b\n" })).rejects.toBeInstanceOf(ScopeError);
    await expect(setNodeAttribute({ workspaceId: w.ws, actor: await w.ai(), nodeId: asked, attribute: { key: "mood", value: "x", value_type: "text" } })).rejects.toBeInstanceOf(ScopeError);
    expect(await w.body(asked)).toBe("b\n");
    expect((await q(`SELECT 1 FROM node_attributes WHERE node_id = $1 AND key = 'mood'`, [asked])).rows).toHaveLength(0);
  });

  it("a move between the two takes the stricter one", async () => {
    const w = await twoSpaces("aw-move");
    const direct = await w.note("m\n");
    const actor = await w.ai();
    // the AI's token never moves a note between spaces; the owner's way in does, and the rule is mutate()'s either way
    await expect(moveToSpace(actor, w.ws, direct, w.asked, await membershipEpoch(w.ws))).rejects.toBeTruthy();
    expect((await q<{ s: string }>(`SELECT space_id::text AS s FROM content_nodes WHERE id = $1`, [direct])).rows[0]!.s).toBe(w.space);
  });

  it("a change of the setting applies to the next write", async () => {
    const w = await twoSpaces("aw-tighten");
    const id = await w.note("a\n");
    await w.edit(id, "a\n", "a2\n");
    const stale = await w.ai(); // signed in while it wrote directly
    await patchRole(w.ws, w.agent.id, { spaceWrite: { spaceId: w.space, aiWrite: "suggest" } }, { actor: w.owner });
    await expect(updateNode(w.ws, id, { markdown: "a3\n" }, { actor: stale, source: "agent", baseMarkdown: "a2\n" })).rejects.toBeInstanceOf(ScopeError);
    await w.edit(id, "a2\n", "a3\n");
    expect(await w.body(id)).toBe("a2\n");
    expect(await w.suggestions(id)).toBe(1);
  });

  it("adds a note under one kept off the site, which then starts 不發布 too; it never chooses the mark itself", async () => {
    const w = await twoSpaces("aw-keptoff");
    const parent = await w.note("p\n");
    await setNodeAttribute({ workspaceId: w.ws, actor: w.owner, nodeId: parent, attribute: { key: "_published", value: "false", value_type: "text" } });
    const child = (await w.run("createNode", { title: `kept ${w.stamp}`, parent_id: parent })) as { id: string };
    expect((await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = '_published'`, [child.id])).rows).toEqual([{ value: "false" }]);
    await expect(setNodeAttribute({ workspaceId: w.ws, actor: await w.ai(), nodeId: child.id, attribute: { key: "_published", value: "true", value_type: "text" } })).rejects.toBeInstanceOf(AuthorityError);
  });

  it("a new {tag} in the text it writes is made where it writes directly, and nothing is made where it only suggests", async () => {
    const w = await twoSpaces("aw-tag");
    const tags = async (name: string) => (await q(`SELECT 1 FROM content_nodes WHERE node_type = 'class_tag' AND title = $1`, [name])).rows.length;
    await w.edit(await w.note("t\n"), "t\n", `t {直寫${w.stamp}}\n`);
    expect(await tags(`直寫${w.stamp}`)).toBe(1);
    const asked = await w.note("t\n", w.asked);
    await w.edit(asked, "t\n", `t {建議${w.stamp}}\n`);
    expect(await tags(`建議${w.stamp}`)).toBe(0);
  });

  it("never publishes, deletes for good, changes who is a member, its own setting or a connection code", async () => {
    const w = await twoSpaces("aw-never");
    const id = await w.note("n\n");
    const actor: ActorCtx = await w.ai();
    await expect(setNodeAttribute({ workspaceId: w.ws, actor, nodeId: id, attribute: { key: "_published", value: "true", value_type: "text" } })).rejects.toBeTruthy();
    await expect(w.edit(id, "n\n", "---\n_published: true\n---\nn\n")).resolves.toBeTruthy();
    expect((await q(`SELECT 1 FROM node_attributes WHERE node_id = $1 AND key = '_published' AND value::text LIKE '%true%'`, [id])).rows).toHaveLength(0);
    await expect(setMember(actor, w.ws, w.asked, w.agent.id, "edit", "apply")).rejects.toBeInstanceOf(AuthorityError);
    await expect(patchRole(w.ws, w.agent.id, { spaceWrite: { spaceId: w.asked, aiWrite: "apply" } }, { actor })).rejects.toBeInstanceOf(AuthorityError);
    const { app } = await import("../app.js");
    const as = (path: string, method: string) => app.request(path, { method, headers: { authorization: `Bearer ${w.code.plaintext}`, origin: "http://localhost" } });
    expect([401, 403]).toContain((await as(`/api/nodes/${id}/purge`, "DELETE")).status);
    expect([401, 403]).toContain((await as(`/api/actors/${w.agent.id}/tokens`, "POST")).status);
    expect((await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [id])).rows).toHaveLength(1);
  });

  it("table: each kind of event, for an AI that writes directly and for one that only suggests", () => {
    const as = (writeMode: "apply" | "suggest"): ActorCtx => ({ id: "x", name: "x", type: "agent",
      tokenScope: { tokenId: "x", allowedTools: null, access: "write", writeMode, directSpaceIds: [], expiresAt: null } });
    const allowed = (writeMode: "apply" | "suggest", type: string) => { try { assertWriteModeAllows(as(writeMode), type); return true; } catch { return false; } };
    for (const [type, direct] of Object.entries(AI_DIRECT_EVENTS)) {
      expect(allowed("apply", type), type).toBe(direct || type === "AI_SUGGESTION_CREATED");
      expect(allowed("suggest", type), type).toBe(type === "AI_SUGGESTION_CREATED");
    }
    expect(allowed("apply", "SOMETHING_NEW"), "a kind that is not listed").toBe(false);
  });
});
