// Pausing an AI role (agent_runners.enabled = false, what Settings shows as 「已暫停」) stops its connection codes too,
// not only the @ mentions; resuming gives the same codes back.
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../db.js";
import { setRunnerEnabled } from "../services/agentSessions.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("a paused AI role's connection codes", () => {
  it("open nothing while paused and work again when resumed", async () => {
    const w = await agentWorld("pausedtoken");
    const code = await createToken(w.agent.id, { name: "code", issuedBy: w.owner.id, access: "write" });
    const before = await resolveBearerActor(code.plaintext, w.ws);
    expect(before?.id).toBe(w.agent.id);
    await setRunnerEnabled(w.ws, w.agent.id, false, { actor: w.owner });
    expect(await resolveBearerActor(code.plaintext, w.ws)).toBeNull();
    // a request already signed in is refused at its next write too (the check made again under the event lock)
    await expect(resolveCurrentActor(before!, w.ws)).rejects.toThrow();
    await setRunnerEnabled(w.ws, w.agent.id, true, { actor: w.owner });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(w.agent.id);
  });

  it("an AI that never had an @name is untouched", async () => {
    const w = await agentWorld("noname");
    const other = await persistActor(w.ws, { id: "", name: "Plain", role: "editor", type: "agent" });
    const code = await createToken(other.id, { name: "code", issuedBy: w.owner.id, access: "write" });
    await setRunnerEnabled(w.ws, w.agent.id, false, { actor: w.owner });
    expect((await resolveBearerActor(code.plaintext, w.ws))?.id).toBe(other.id);
  });
});
