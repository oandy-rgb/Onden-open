// Undo of an AI run (History → 「復原這次修改」) after a person wrote BETWEEN two of the run's writes, through the real route:
// whatever the order, nothing the person typed goes, and what the run added goes. A line of the run may stay only where
// a line of the person's ended up in the same stretch of added paragraphs (the merge cannot tell them apart there), and
// then the answer says so.
//
//   PROPS_SEED=123 npx vitest run src/test/properties/historyRunUndoBetween.property.integration.test.ts
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import fc from "fast-check";

let WS = "";
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => WS }));

import { apiOnError } from "../../httpError.js";
import { pool, q } from "../../db.js";
import historyRouter from "../../routes/history.js";
import { startSession } from "../../services/agentSessions.js";
import { endSession } from "../../services/agentSessionStore.js";
import { updateNode } from "../../services/nodeUpdate.js";
import type { ActorCtx } from "../../types.js";
import { agentWorld, sessionActor } from "../helpers/agentSessionFixture.js";
import { checkAsync, PROPS_RUNS } from "../helpers/propsConfig.js";
import { isTestDatabase } from "../helpers/testDatabase.js";

afterAll(async () => { await pool.end(); });

/** Paragraphs the note starts with, so that what the two add is often apart. */
const FIXED = ["開頭", "中段一", "中段二", "結尾"];

type Step = { who: "run" | "person"; at: number };
const step: fc.Arbitrary<Step> = fc.record({ who: fc.constantFrom("run" as const, "person" as const), at: fc.nat(20) });

describe.skipIf(!isTestDatabase())("undo of a run the person wrote in between", () => {
  let w: Awaited<ReturnType<typeof agentWorld>>;
  beforeAll(async () => {
    w = await agentWorld("runbetween", { ownWorkspace: { modules: [] } });
    WS = w.ws;
  });

  async function undo(actor: ActorCtx, run: string, nodeId: string) {
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    app.route("/api/history", historyRouter);
    const r = await app.request(`/api/history/agent-runs/${run}/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ node_ids: [nodeId] }) });
    expect(r.status).toBe(200);
    return (await r.json()) as { undone: string[]; kept?: string[]; conflicts: string[] };
  }

  async function play(steps: Step[]): Promise<void> {
    const mention = `@${w.handle} 整理`;
    const host = await w.note(mention);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId: host, target: { blockText: mention } });
    const run = await sessionActor(session, w.agent);
    const note = await w.note(`${FIXED.join("\n\n")}\n`);
    const added = { run: [] as string[], person: [] as string[] };
    for (const [n, { who, at }] of steps.entries()) {
      const paragraphs = (await w.body(note)).split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
      // unlike each other, so no line reads as another one changed
      const mine = `${who === "run" ? "機器" : "手打"}${"甲乙丙丁戊己庚辛壬癸"[n % 10]}${"子丑寅卯辰巳午未申酉"[(n * 3) % 10]}第${n}段`;
      paragraphs.splice(at % (paragraphs.length + 1), 0, mine);
      await updateNode(w.ws, note, { markdown: `${paragraphs.join("\n\n")}\n` }, { actor: who === "run" ? run : w.owner });
      added[who].push(mine);
    }
    await endSession(w.ws, session.id, "cancelled");
    // an agent may start only so many sessions an hour: a shrinking run would hit that instead of the failure
    await q(`UPDATE agent_sessions SET created_at = created_at - interval '2 hours' WHERE id = $1`, [session.id]);
    if (!added.run.length) return;
    // The added paragraphs, stretch by stretch between the ones the note started with.
    const stretches: string[][] = [[]];
    for (const p of (await w.body(note)).split(/\n\n+/).map((each) => each.trim()).filter(Boolean)) {
      if (FIXED.includes(p)) stretches.push([]);
      else stretches.at(-1)!.push(p);
    }
    const mixed = stretches.filter((lines) => lines.some((l) => added.run.includes(l)) && lines.some((l) => added.person.includes(l)));
    const answer = await undo(w.owner, session.id, note);
    const after = await w.body(note);
    const where = `steps ${JSON.stringify(steps)} answer ${JSON.stringify(answer)}\n${after}`;
    const left = added.run.filter((line) => after.includes(line));
    const said = !!answer.kept?.includes(note) || answer.conflicts.includes(note);
    expect(answer.undone, where).toContain(note);
    expect(added.person.filter((line) => !after.includes(line)), where).toEqual([]);
    expect(FIXED.filter((line) => !after.includes(line)), where).toEqual([]);
    expect(left.filter((line) => !mixed.flat().includes(line)), where).toEqual([]);
    if (left.length) expect(said, where).toBe(true);
    if (!mixed.length) expect(said, where).toBe(false);
  }

  it("keeps everything the person typed", async () => {
    await checkAsync(fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 6 }), play), Math.ceil(PROPS_RUNS / 16));
  }, process.env.PROPS_RUNS ? 600_000 : 120_000);
});
