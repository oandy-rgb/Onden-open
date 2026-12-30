// Pausing an AI role (agent_runners.enabled = false, what Settings shows as 「已暫停」) stops its connection codes too,
// not only the @ mentions; resuming gives the same codes back.
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../db.js";
import { configureRunner, setRunnerEnabled } from "../services/agentSessions.js";
import { roleRuntimes } from "../services/aiRoles.js";
import { setMember } from "../services/spaces.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("a paused AI role's connection codes", () => {
  it("open nothing while paused and work again when resumed", async () => {
    const w = await agentWorld("pausedtoken");
    const code = await createToken(w.agent.id, { name: "code", issuedBy: w.owner.id, access: "write", allowedTools: null, expiresAt: null, sessionId: null });
    const before = await resolveBearerActor(code.plaintext, w.ws);
    expect(before?.id).toBe(w.agent.id);
    await setRunnerEnabled(w.ws, w.agent.id, false, { actor: w.owner });
    expect(await resolveBearerActor(code.plaintext, w.ws)).toBeNull();
    // a request already signed in is refused at its next write too (the check made again under the event lock)
    await expect(resolveCurrentActor(before!, w.ws)).rejects.toThrow();
    await setRunnerEnabled(w.ws, w.agent.id, true, { actor: w.owner });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(w.agent.id);
  });

  it("an AI that has a name and a direct-edit rule but was never turned on is not paused; pause and resume work from there", async () => {
    const w = await agentWorld("nameonly");
    const other = await persistActor(w.ws, { id: "", name: `Named ${w.stamp}`, role: "editor", type: "agent" });
    await configureRunner(w.ws, other.id, { handle: `n${w.handle}` }, { actor: w.owner });
    await setMember(w.owner, w.ws, w.space, other.id, "edit", "apply"); // direct in that space
    const code = await createToken(other.id, { name: "code", issuedBy: w.owner.id, access: "write", allowedTools: null, expiresAt: null, sessionId: null });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(other.id);
    const paused = async () => (await roleRuntimes(w.ws, { actor: w.owner })).find((r) => r.actor_id === other.id)!.paused;
    expect(await paused()).toBe(false);
    await setRunnerEnabled(w.ws, other.id, false, { actor: w.owner });
    expect(await resolveBearerActor(code.plaintext, w.ws)).toBeNull();
    expect(await paused()).toBe(true);
    await setRunnerEnabled(w.ws, other.id, true, { actor: w.owner });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(other.id);
  });

  it("an AI that never had an @name is untouched", async () => {
    const w = await agentWorld("noname");
    const other = await persistActor(w.ws, { id: "", name: "Plain", role: "editor", type: "agent" });
    const code = await createToken(other.id, { name: "code", issuedBy: w.owner.id, access: "write", allowedTools: null, expiresAt: null, sessionId: null });
    await setRunnerEnabled(w.ws, w.agent.id, false, { actor: w.owner });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(other.id);
  });
});
