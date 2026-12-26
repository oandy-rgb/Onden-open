// Random undo / redo of an AI run (History → 「復原這次修改」), through the real routes.
//
// A generated run: an agent writes some existing notes and creates some, then a
// random sequence of "the run writes a note again", "undo these notes", "redo
// these notes" (the chosen notes are any subset, created notes included). A
// small model follows every note; after each step the database must agree.
//
// Invariants (scan 15, M3 / M4 / M5):
//  R1  a note the run created is never undone, never deleted, its text never changes (answered `skipped`);
//  R2  an undo puts every chosen written note back to its text before the run, a redo to the run's latest text;
//      a note not undone cannot be redone (skipped, unchanged);
//  R3  the run reads as undone exactly when every note it wrote (not created) is undone: a partial undo leaves it
//      open, and a note the run writes again after being undone makes the run open again (M5);
//  R4  the notes left after a partial undo can still be undone: the next undo of them succeeds (M4);
//  R5  while the agent's session is open an undo or redo answers 409 and changes nothing; once it ended it works (M5).
//  R6  the prompt of a run (the run card's summary, listMySessions / getSessionLog) is shown only to the person who started
//      it and to the workspace owner, however the reader's role in the space (viewer / editor) and whoever the agent reads
//      for: everyone else who can see the run sees it without the prompt, an empty string (scan 15, M9).
// Each invariant also has a fixed minimal counterexample below.
//
// MIXED FEATURES (the last describe): a person and the run take turns on one note of paragraphs and task lines, paragraphs
// are reordered, cut and pasted, tagged, the tag renamed or merged, and the run undone; after every step
// helpers/keptInNote.ts checkKept. Situations that fail on this code and are being fixed elsewhere are left out of the
// random plans unless PROPS_INCLUDE_KNOWN=1 (see KNOWN below).
//
//   PROPS_SEED=123 PROPS_RUNS=100 npx vitest run src/test/properties/historyRunUndo.property.integration.test.ts
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ALIGN_VERSION_TIMES_SQL } from "../helpers/alignVersionTimes.js";
import { Hono } from "hono";
import fc from "fast-check";
import { createHash, randomUUID } from "node:crypto";

vi.hoisted(() => { process.env.ONDEN_TIMEZONE = "Asia/Taipei"; });

let WS = "";
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => WS }));

import { apiOnError } from "../../httpError.js";
import { pool, q } from "../../db.js";
import historyRouter from "../../routes/history.js";
import { localDayId } from "../../localDay.js";
import { startSession } from "../../services/agentSessions.js";
import { endSession } from "../../services/agentSessionStore.js";
import { createNote } from "../../services/noteCreate.js";
import { updateNode } from "../../services/nodeUpdate.js";
import type { ActorCtx } from "../../types.js";
import { getSessionLog, listMySessions } from "../../services/agentTools/sessionMemory.js";
import { persistActor } from "../helpers/persistActor.js";
import { makeSpace } from "../helpers/spaceFixtures.js";
import { agentWorld, sessionActor } from "../helpers/agentSessionFixture.js";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { checkAsync, INCLUDE_KNOWN } from "../helpers/propsConfig.js";
import tagsRouter from "../../routes/tags.js";
import tasksRouter from "../../modules/tasks/routes.js";
import { mergeTags } from "../../services/tagMerge.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { paragraphsIn, bodyOfParagraphs, checkKept, reordered, paragraphTaskId, typeWord, writeTag, type Kept } from "../helpers/keptInNote.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

function appFor(actor: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/history", historyRouter);
  return app;
}
const call = async (actor: ActorCtx, path: string, json?: unknown) => {
  const r = await appFor(actor).request(`/api/history${path}`, json === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json),
  });
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;

/** Move events to a chosen time (domain_events is append-only; a fixture may bend that on its own connection). */
async function stamp(ids: string[], at: Date) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(`UPDATE domain_events SET created_at = $2 WHERE id = ANY($1::bigint[])`, [ids, at]);
    await client.query(ALIGN_VERSION_TIMES_SQL);
    await client.query("COMMIT");
  } finally { client.release(); }
}

type Step =
  | { kind: "write"; note: number }
  | { kind: "undo"; mask: number }
  | { kind: "redo"; mask: number };
type Plan = { existing: number; created: number; steps: Step[] };

const planArb: fc.Arbitrary<Plan> = fc.record({
  existing: fc.integer({ min: 1, max: 3 }),
  created: fc.integer({ min: 0, max: 2 }),
}).chain(({ existing, created }) => fc.record({
  existing: fc.constant(existing),
  created: fc.constant(created),
  steps: fc.array(fc.oneof(
    fc.record({ kind: fc.constant("write" as const), note: fc.integer({ min: 0, max: existing - 1 }) }),
    fc.record({ kind: fc.constant("undo" as const), mask: fc.integer({ min: 1, max: 31 }) }),
    fc.record({ kind: fc.constant("redo" as const), mask: fc.integer({ min: 1, max: 31 }) }),
  ), { minLength: 1, maxLength: 7 }),
}));

describe.skipIf(!isTestDb)("history run undo: random undo / redo of an agent run (model based)", () => {
  let w: World;
  let dayCounter = 20; // every plan gets a day of its own: legacy runs are cut by time
  const nextDay = () => localDayId(new Date(Date.now() - ++dayCounter * 86_400_000));

  beforeAll(async () => {
    w = await agentWorld("runundo", { ownWorkspace: { modules: [] } });
    WS = w.ws;
  });

  const lastBodyEvent = async (nodeId: string) =>
    (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND payload ? 'body_hash' ORDER BY domain_events.id DESC LIMIT 1`, [nodeId])).rows[0]!.id;
  const maxEvent = async () => (await q<{ id: string }>(`SELECT COALESCE(max(id), 0)::text AS id FROM domain_events WHERE workspace_id = $1`, [WS])).rows[0]!.id;
  const live = async (id: string) => (await q<{ d: boolean }>(`SELECT deleted_at IS NOT NULL AS d FROM content_nodes WHERE id = $1`, [id])).rows[0]!.d === false;

  /** Runs `plan` as a legacy (resident token) run on a day of its own and checks R1–R4. */
  async function runLegacy(plan: Plan): Promise<void> {
    const day = nextDay();
    let minute = 0;
    const tick = async (since: string) => {
      // keep every event of the plan inside one 10-minute-gap run, in order
      const ids = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND id > $2::bigint ORDER BY domain_events.id`, [WS, since])).rows.map((r) => r.id);
      for (const id of ids) { minute++; await stamp([id], new Date(`${day}T10:${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}+08:00`)); }
    };
    const pre: string[] = [];
    const agentText: string[] = []; // the run's latest text of each existing note
    const ids: string[] = [];
    for (let i = 0; i < plan.existing; i++) { ids.push(await w.note(`n${i}\n`)); pre.push(`n${i}\n`); agentText.push(`n${i}\n`); }
    const madeIds: string[] = [];
    const marker0 = await maxEvent();
    // first writes of every existing note, then the created notes: all the run's
    const written: boolean[] = ids.map(() => true);
    for (let i = 0; i < plan.existing; i++) { agentText[i] = `n${i} agent 0\n`; await updateNode(WS, ids[i]!, { markdown: agentText[i]! }, { actor: w.agent }); }
    for (let c = 0; c < plan.created; c++) {
      madeIds.push((await createNote({ actor: w.agent, workspaceId: WS, title: `made ${w.stamp} ${dayCounter}-${c}`, markdown: `new ${c}\n`, spaceId: w.space, event: { uiContext: "test" } })).node.id as string);
    }
    await tick(marker0);
    const firstEvent = (await q<{ id: string }>(`SELECT min(id)::text AS id FROM domain_events WHERE workspace_id = $1 AND id > $2::bigint AND actor_id = $3 AND payload ? 'body_hash'`, [WS, marker0, w.agent.id])).rows[0]!.id;
    const run = `legacy:${w.agent.id}:${firstEvent}`;
    const undone: boolean[] = ids.map(() => false);
    const all = [...ids, ...madeIds];
    const pick = (mask: number) => all.filter((_, i) => (mask >> i) & 1);
    const trace: string[] = [];
    const fail = (m: string): never => { throw new Error(`${m}\nplan ${JSON.stringify(plan)}\ntrace\n${trace.join("\n")}`); };

    const checkAfter = async (label: string) => {
      for (let i = 0; i < ids.length; i++) {
        const expected = undone[i] ? pre[i]! : agentText[i]!;
        const got = await w.body(ids[i]!);
        if (got !== expected) fail(`${label}: note ${i} is ${JSON.stringify(got)}, expected ${JSON.stringify(expected)} (R2)`);
      }
      for (let c = 0; c < madeIds.length; c++) {
        if (!(await live(madeIds[c]!)) || (await w.body(madeIds[c]!)) !== `new ${c}\n`) fail(`${label}: created note ${c} was touched (R1)`);
      }
      const card = (await call(w.owner, `/day?date=${day}`)).body.agent_runs?.find((r: { run_id: string }) => r.run_id === run);
      if (!card) fail(`${label}: the run is not on its day`);
      const shouldBeUndone = undone.every(Boolean);
      if (card.undone !== shouldBeUndone) fail(`${label}: card.undone=${card.undone}, expected ${shouldBeUndone} (R3)`);
      for (const n of card.notes) if (madeIds.includes(n.id) !== (n.created === true)) fail(`${label}: created flag wrong for a note (R1/M3)`);
    };

    await checkAfter("start");
    for (const [n, step] of plan.steps.entries()) {
      const marker = await maxEvent();
      if (step.kind === "write") {
        agentText[step.note] = `n${step.note} agent ${n + 1}\n`;
        await updateNode(WS, ids[step.note]!, { markdown: agentText[step.note]! }, { actor: w.agent });
        undone[step.note] = false;
        trace.push(`#${n} run writes note ${step.note} again`);
      } else {
        const chosen = pick(step.mask);
        const r = await call(w.owner, `/agent-runs/${run}/${step.kind}`, { node_ids: chosen });
        trace.push(`#${n} ${step.kind} ${JSON.stringify(chosen.map((id) => all.indexOf(id)))} → ${r.status} ${JSON.stringify(r.body)}`);
        if (r.status !== 200) fail(`step ${n}: ${step.kind} answered ${r.status}`);
        for (const id of chosen) {
          const i = ids.indexOf(id);
          const answeredUndone = r.body.undone.includes(id);
          if (i < 0) { if (answeredUndone || !r.body.skipped.includes(id)) fail(`step ${n}: created note was not skipped (R1)`); continue; }
          if (step.kind === "undo") {
            if (!answeredUndone) fail(`step ${n}: undo of a written note was not carried out (R4)`);
            undone[i] = true;
          } else if (undone[i]) { if (!answeredUndone) fail(`step ${n}: redo of an undone note was not carried out`); undone[i] = false; }
          else if (answeredUndone || !r.body.skipped.includes(id)) fail(`step ${n}: redo of a note that was not undone must be skipped (R2)`);
        }
      }
      await tick(marker);
      await checkAfter(`step ${n}`);
    }
    void written;
  }

  it("random plans: R1–R4", async () => {
    await checkAsync(fc.asyncProperty(planArb, async (plan) => { await runLegacy(plan); }), 25);
  }, 600_000);

  /** R5 with R1: a session's run. */
  async function runSession(mask: number, created: number): Promise<void> {
    const mention = `@${w.handle} 整理`;
    const host = await w.note(mention);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId: host, target: { blockText: mention } });
    const sess = await sessionActor(session, w.agent);
    const note = await w.note("orig\n");
    await updateNode(WS, note, { markdown: "agent\n" }, { actor: sess });
    const made: string[] = [];
    for (let c = 0; c < created; c++) made.push((await createNote({ actor: sess, workspaceId: WS, title: `smade ${w.stamp} ${session.id.slice(0, 6)}${c}`, markdown: "new\n", spaceId: w.space, event: { uiContext: "test" } })).node.id as string);
    const chosen = [note, ...made].filter((_, i) => (mask >> i) & 1);
    for (const action of ["undo", "redo"]) {
      const r = await call(w.owner, `/agent-runs/${session.id}/${action}`, { node_ids: chosen });
      expect(r.status, `${action} while open`).toBe(409);
      expect(await w.body(note)).toBe("agent\n");
    }
    await endSession(WS, session.id, "cancelled");
    const done = await call(w.owner, `/agent-runs/${session.id}/undo`, { node_ids: chosen });
    expect(done.status).toBe(200);
    expect(await w.body(note)).toBe(chosen.includes(note) ? "orig\n" : "agent\n");
    for (const id of made) { expect(await live(id)).toBe(true); expect(done.body.undone).not.toContain(id); }
  }

  it("random session runs: R5 (and R1)", async () => {
    await checkAsync(fc.asyncProperty(fc.integer({ min: 1, max: 7 }), fc.integer({ min: 0, max: 2 }), runSession), 8);
  }, 600_000);

  /** R6: a run started by member `starter`; every reader of the run's note sees the prompt iff it is the sender or the owner. */
  async function checkPromptVisibility(roles: Array<"viewer" | "editor">, starterIdx: number): Promise<void> {
    const members: ActorCtx[] = [];
    for (const [i, role] of roles.entries()) members.push(await persistActor(WS, { id: "", name: `Member ${w.stamp} ${i}`, role, type: "human" }));
    const space = await makeSpace(WS, `prompt ${w.stamp} ${members[0]!.id.slice(0, 6)}`, [
      { id: w.owner.id, role: "manager" }, { id: w.agent.id, role: "editor" },
      ...members.map((m, i) => ({ id: m.id, role: roles[i]! })),
    ]);
    const secret = `SECRET-${members[0]!.id.slice(0, 8)}-${starterIdx}`;
    const mention = `@${w.handle} ${secret}`;
    const host = await w.note(mention, space);
    const { session } = await startSession(WS, { actor: w.owner, nodeId: host, target: { blockText: mention } });
    const starter = members[starterIdx]!;
    // The run is written under the owner's authority (a viewer's session could not write); only then is the sender swapped.
    const sess = await sessionActor(session, w.agent);
    const note = await w.note("orig\n", space);
    await updateNode(WS, note, { markdown: "agent\n" }, { actor: sess });
    await endSession(WS, session.id, "cancelled");
    await q(`UPDATE agent_sessions SET initiator_id = $2 WHERE id = $1`, [session.id, starter.id]);

    const readers: Array<{ label: string; actor: ActorCtx; sees: boolean }> = [
      { label: "owner", actor: w.owner, sees: true },
      ...members.map((m, i) => ({ label: `member ${i} (${roles[i]})`, actor: m, sees: i === starterIdx })),
    ];
    for (const { label, actor, sees } of readers) {
      const card = (await call(actor, `/day?date=${localDayId()}`)).body.agent_runs?.find((r: { run_id: string }) => r.run_id === session.id);
      expect(card, `${label} sees the run card`).toBeTruthy();
      if (sees) expect(card.summary, `${label} sees the prompt`).toContain(secret);
      else expect(card.summary, `${label} sees no prompt`).toBe("");
      if (!sees) expect(JSON.stringify(card)).not.toContain(secret);
    }
    // The agent reads for the person its token was issued to (the tool handlers directly: the registry's rate limit is not under test).
    for (const { label, person, sees } of [
      { label: "agent for owner", person: w.owner.id, sees: true },
      ...members.map((m, i) => ({ label: `agent for member ${i}`, person: m.id, sees: i === starterIdx })),
      { label: "agent for nobody", person: null as string | null, sees: false },
    ]) {
      const asAgent: ActorCtx = { ...w.agent, tokenScope: { ...w.agent.tokenScope!, issuedBy: person } };
      const ctxOf = { actor: asAgent, workspaceId: WS };
      const listed = (await listMySessions.handler({ nodeId: host, limit: 20 }, ctxOf as never)).find((x) => x.id === session.id);
      const logged = await getSessionLog.handler({ sessionId: session.id }, ctxOf as never);
      for (const got of [listed?.prompt, logged.prompt]) {
        if (sees) expect(got, `${label} sees the prompt`).toContain(secret);
        else expect(got, `${label} sees no prompt`).toBe("");
      }
    }
  }

  it("random readers × roles × starter: the prompt only for the sender and the owner (R6)", async () => {
    await checkAsync(fc.asyncProperty(
      fc.array(fc.constantFrom("viewer" as const, "editor" as const), { minLength: 2, maxLength: 3 }),
      fc.nat(),
      async (roles, pick) => { await checkPromptVisibility(roles, pick % roles.length); },
    ), 8);
  }, 600_000);

  // ── fixed minimal counterexamples ────────────────────────────────────────
  it("M9: a viewer who reads one of the run's notes sees the run card without the prompt", async () => {
    await checkPromptVisibility(["editor", "viewer"], 0);
  }, 60_000);
  it("M5: an open session cannot be undone", async () => { await runSession(1, 0); }, 60_000);
  it("M5: a note the run writes again after an undo makes the run open again", async () => {
    await runLegacy({ existing: 1, created: 0, steps: [{ kind: "undo", mask: 1 }, { kind: "write", note: 0 }] });
  }, 60_000);
  it("M3: a note the run created is skipped, never deleted", async () => {
    await runLegacy({ existing: 1, created: 1, steps: [{ kind: "undo", mask: 3 }] });
  }, 60_000);
  it("M4: a partial undo leaves the run open and the rest undoable", async () => {
    await runLegacy({ existing: 2, created: 0, steps: [{ kind: "undo", mask: 1 }, { kind: "undo", mask: 2 }] });
  }, 60_000);
});

// ── A person, the run, moved paragraphs and paragraph tags on one note ────

registerShippedModules();

type Mixed =
  | { kind: "type" | "cut"; at: number }
  | { kind: "add"; task: boolean }
  | { kind: "paste"; at: number }
  | { kind: "reorder"; by: number }
  | { kind: "tag"; at: number; tag: number }
  | { kind: "rename"; tag: number }
  | { kind: "merge"; tag: number; into: number }
  | { kind: "agentAppend"; at: number }
  | { kind: "agentAdd" }
  | { kind: "agentReorder"; by: number }
  | { kind: "undo" };

const at = fc.nat(1000);
const mixedStep: fc.Arbitrary<Mixed> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("type" as const), at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("add" as const), task: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("cut" as const), at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("paste" as const), at }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("reorder" as const), by: at }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("tag" as const), at, tag: at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("rename" as const), tag: at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("merge" as const), tag: at, into: at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("agentAppend" as const), at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("agentAdd" as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("agentReorder" as const), by: at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("undo" as const) }) },
);

/** KNOWN, left out of the random plans until the fixes are in (#3357 rows 37 and 42):
 *  - a run that wrote in two goes with the person writing in between is undone: their words go too (history/agentRunUndo);
 *  - more than 5 paragraphs moved in one save make new tasks of some (blockAnchors/mapping FIND_BUDGET): at most 5 paragraphs;
 *  - a merge leaves a paragraph's tag on the merged tag: a tag that a paragraph writes is not merged away;
 *  - after a rename the text still writes the old name, and the next save makes that tag again: nothing is saved
 *    after a rename of a tag that a paragraph writes.
 *  Found by this property, pinned below, also left out:
 *  - while a cut line that had {…} is away, another line can be taken for it: a newly typed task line gets no task, a
 *    newly tagged paragraph gets no tag (#3445). No new {…} is written until it is pasted back;
 *  - a task line moved AND edited by one save loses its task, so an undo of a run that reordered is not made (#3446).
 *  - two paragraphs writing the same long tag, moved past a third, can swap tasks (#3455): a tag is written into one
 *    paragraph only, and tag names are unlike each other. (#3455's other case, a tag added to a task line in the same
 *    save as a new paragraph, needs two changes in one save, which no step here makes.)
 *  A tag renamed and then merged stays on the paragraphs (#3447): covered by the rename and merge lines above. */
const MAX_PARAS = INCLUDE_KNOWN ? 10 : 5;

describe.skipIf(!isTestDb)("history run undo mixed with paragraph moves, tasks and paragraph tags", () => {
  let w: World; // one per history: an agent is limited to 30 sessions an hour

  async function send(path: string, method: string, json: unknown) {
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", w.owner); await next(); });
    app.route("/tags", tagsRouter);
    app.route("/tasks", tasksRouter);
    const r = await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    expect(r.status, `${method} ${path}`).toBeLessThan(300);
    return (await r.json()) as { id: string };
  }

  async function play(steps: Mixed[]): Promise<void> {
    w = await agentWorld("mixed", { ownWorkspace: { modules: ["tasks"] } });
    WS = w.ws;
    let n = 0;
    // unlike each other: a new line almost equal to a removed one is taken for that one (blockAnchors), which is not what this is about
    const word = (who: string) => `【${who}${createHash("sha256").update(`${++n}`).digest("hex").slice(0, 16)}】`;
    const typed = new Set<string>();
    const tasks = new Map<string, { id: string; day: string | null }>();
    const tags = new Map<string, Set<string>>(); // mark → tag ids
    const agentMarks = new Set<string>();
    // unlike each other (a shared long start is enough for #3455)
    const tagName = () => createHash("sha256").update(`tag ${++n}`).digest("hex").slice(0, 10);
    const live: Array<{ id: string; name: string }> = [];
    const aiWords: string[] = []; // what the run typed and added
    for (let i = 0; i < 2; i++) {
      const name = tagName();
      live.push({ id: (await send("/tags", "POST", { name })).id, name });
    }
    let stale = false; // a paragraph writes a tag's old name (KNOWN)
    let cut: { block: string; mark: string } | null = null;
    const host = await w.note(`@${w.handle} 整理`);
    const { session } = await startSession(WS, { actor: w.owner, nodeId: host, target: { blockText: `@${w.handle} 整理` } });
    const agent = await sessionActor(session, w.agent);
    let reorderedByRun = false;
    let ran = false, undone = false, personSinceRun = false, wroteAfterPerson = false;

    const noteId = await w.note("");
    const blocks = async () => paragraphsIn(await w.body(noteId));
    /** True when the note's text changed (a run that only saved the same text did not run). */
    const save = async (next: string[], actor: ActorCtx) => {
      const before = await w.body(noteId);
      await updateNode(WS, noteId, { markdown: bodyOfParagraphs(next) }, { actor });
      return before !== await w.body(noteId);
    };
    const markOf = (block: string) => /【[段任機][0-9a-f]+】/.exec(block)?.[0] ?? null;
    /** The paragraphs a person made (never the run's own). */
    const mine = (list: string[]) => list.filter((b) => !agentMarks.has(markOf(b) ?? ""));
    const kept = (): Kept => ({
      typed: [...typed].filter((t) => !cut?.block.includes(t)),
      tasks: new Map([...tasks].filter(([m]) => m !== cut?.mark)),
      tags: new Map([...tags].filter(([m]) => m !== cut?.mark).map(([m, ids]) => [m, [...ids]])),
    });
    const trace: string[] = [];
    const check = async () => {
      try { await checkKept(noteId, kept(), trace.join(" → ")); } catch (error) {
        if (error instanceof Error) error.message += `\nsteps ${JSON.stringify(steps)}`;
        throw error;
      }
    };
    async function addPara(task: boolean) {
      const mark = word(task ? "任" : "段");
      typed.add(mark);
      await save([...await blocks(), task ? `- [ ] ${mark} {task}` : mark], w.owner);
      if (!task) return;
      const id = (await paragraphTaskId(noteId, mark))!;
      const day = `2027-01-${String((n % 28) + 1).padStart(2, "0")}`;
      await send(`/tasks/${id}`, "PATCH", { when_date: day });
      tasks.set(mark, { id, day });
    }
    await addPara(true);
    await addPara(false);
    await check();

    for (const step of steps) {
      const now = await blocks();
      const own = mine(now);
      if (step.kind.startsWith("agent")) {
        if (undone || (!INCLUDE_KNOWN && stale)) continue;
        // KNOWN: the run writes again after the person wrote between two of its writes
        if (!INCLUDE_KNOWN && ran && personSinceRun) continue;
      } else if (step.kind !== "undo" && step.kind !== "rename" && step.kind !== "merge" && !INCLUDE_KNOWN && stale) continue;
      trace.push(JSON.stringify(step));
      let agentChanged = false;
      if (step.kind === "type" && own.length) {
        const block = own[step.at % own.length]!;
        const t = word("字");
        typed.add(t);
        if (cut === null || !block.includes(cut.mark)) await save(now.map((b) => (b === block ? typeWord(b, t) : b)), w.owner);
      } else if (step.kind === "add" && now.length < MAX_PARAS && (INCLUDE_KNOWN || !(step.task && cut?.block.endsWith("}")))) {
        await addPara(step.task);
      } else if (step.kind === "cut" && !cut && own.length) {
        const block = own[step.at % own.length]!;
        cut = { block, mark: markOf(block)! };
        await save(now.filter((b) => b !== block), w.owner);
      } else if (step.kind === "paste" && cut && now.length < MAX_PARAS) {
        const i = step.at % (now.length + 1);
        const pasted = cut.block;
        cut = null;
        await save([...now.slice(0, i), pasted, ...now.slice(i)], w.owner);
      } else if (step.kind === "reorder" && now.length > 1) {
        await save(reordered(now, step.by), w.owner);
      } else if (step.kind === "tag" && own.length && live.length && (INCLUDE_KNOWN || !cut?.block.endsWith("}"))) {
        const block = own[step.at % own.length]!;
        const tag = live[step.tag % live.length]!;
        const mark = markOf(block)!;
        if (tags.get(mark)?.has(tag.id)) continue;
        if (!INCLUDE_KNOWN && [...tags.values()].some((ids) => ids.has(tag.id))) continue; // #3455
        await save(now.map((b) => (b === block ? writeTag(b, tag.name) : b)), w.owner);
        tags.set(mark, (tags.get(mark) ?? new Set()).add(tag.id));
      } else if (step.kind === "rename" && live.length) {
        const tag = live[step.tag % live.length]!;
        stale ||= [...tags.values()].some((ids) => ids.has(tag.id));
        tag.name = tagName();
        await send(`/tags/${tag.id}`, "PATCH", { name: tag.name });
      } else if (step.kind === "merge" && live.length > 1) {
        const from = step.tag % live.length;
        const source = live[from]!;
        const target = live[(from + 1 + (step.into % (live.length - 1))) % live.length]!;
        if (!INCLUDE_KNOWN && [...tags.values()].some((ids) => ids.has(source.id))) continue;
        await mergeTags(w.owner, WS, source.id, target.id);
        live.splice(from, 1);
        for (const ids of tags.values()) if (ids.delete(source.id)) ids.add(target.id);
      } else if (step.kind === "agentAppend" && now.length) {
        const block = now[step.at % now.length]!;
        const t = word("AI");
        aiWords.push(t);
        agentChanged = await save(now.map((b) => (b === block ? typeWord(b, t) : b)), agent);
      } else if (step.kind === "agentAdd" && now.length < MAX_PARAS) {
        const mark = word("機");
        agentMarks.add(mark);
        aiWords.push(mark);
        agentChanged = await save([...now, mark], agent);
      } else if (step.kind === "agentReorder" && now.length > 1) {
        agentChanged = await save(reordered(now, step.by), agent);
        reorderedByRun ||= agentChanged;
      } else if (step.kind === "undo" && ran && !undone) {
        if (!INCLUDE_KNOWN && (wroteAfterPerson || stale || reorderedByRun)) continue;
        await endSession(WS, session.id, "cancelled");
        const r = await call(w.owner, `/agent-runs/${session.id}/undo`, { node_ids: [noteId] });
        expect(r.status, `undo ${JSON.stringify(r.body)}`).toBe(200);
        undone = true;
        // where the person saved nothing after the run began, the undo takes everything of the run's out
        if (!personSinceRun) {
          const body = await w.body(noteId);
          for (const t of aiWords) expect(body, `${trace.join(" → ")}: the run's ${t} is still there`).not.toContain(t);
        }
      } else continue;
      if (step.kind.startsWith("agent")) { if (agentChanged) { wroteAfterPerson ||= personSinceRun; ran = true; } } else if (ran && step.kind !== "undo") personSinceRun = true;
      await check();
    }
  }

  // ── found by the property above; each turns red when fixed: then make it a plain `it` and drop its line in KNOWN ──
  async function taskAfterSaves(bodies: string[]) {
    w = await agentWorld("mixed", { ownWorkspace: { modules: ["tasks"] } });
    WS = w.ws;
    const noteId = await w.note("");
    for (const markdown of bodies) await updateNode(WS, noteId, { markdown }, { actor: w.owner });
    return { noteId, task: (mark: string) => paragraphTaskId(noteId, mark) };
  }
  itFailsBecause(/a new task line has a task: expected null/)("a task line typed after another task line was deleted is a task", async () => {
    const note = await taskAfterSaves(["- [ ] 買牛奶 {task}\n", "", "- [ ] 下週三跟房東談續約 {task}\n"]);
    expect(await note.task("房東"), "a new task line has a task").not.toBeNull();
  }, 60_000);
  itFailsBecause(/the paragraph has its row: expected \[\]/)("a paragraph tagged after a task line above it was deleted is tagged", async () => {
    const note = await taskAfterSaves(["- [ ] 【任6b86b273ff34fce1】 {task, household-errands}\n\n【段d4735e3a265e16ee】\n", "【段d4735e3a265e16ee】\n", "【段d4735e3a265e16ee】 {household-errands}\n"]);
    const rows = (await q<{ t: string }>(`SELECT text_cache AS t FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL`, [note.noteId])).rows;
    expect(rows.map((r) => r.t), "the paragraph has its row").toEqual(["【段d4735e3a265e16ee】 {household-errands}"]);
  }, 60_000);
  itFailsBecause(/the moved line keeps its task: expected null/)("a task line moved and edited by one save keeps its task", async () => {
    const note = await taskAfterSaves(["- [ ] 買牛奶 和蛋 {task}\n\n這週的事\n", "這週的事\n\n- [ ] 買牛奶 {task}\n"]);
    expect(await note.task("買牛奶"), "the moved line keeps its task").not.toBeNull();
  }, 60_000);

  /** The first save, then `after`: the line `mark` is on is still the task it was. */
  async function keepsItsTask(before: string, after: string, mark: string) {
    const note = await taskAfterSaves([before]);
    const id = await note.task(mark);
    expect(id).not.toBeNull();
    await updateNode(WS, note.noteId, { markdown: after }, { actor: w.owner });
    expect(await note.task(mark), "the line is still its task").toBe(id);
  }
  itFailsBecause(/the line is still its task/)("#3455: two paragraphs with one long tag swapped past a third keep their tasks", async () => {
    const [task, between, other] = ["- [ ] 寫第三章作業 {task, operating-systems}", "晚點再說", "讀完第五章 {operating-systems}"];
    await keepsItsTask(`${task}\n\n${between}\n\n${other}\n`, `${other}\n\n${between}\n\n${task}\n`, "寫第三章作業");
  }, 60_000);
  itFailsBecause(/the line is still its task/)("#3455: a task line tagged in the same save as a new paragraph keeps its task", async () => {
    await keepsItsTask("- [ ] 買牛奶和蛋 {task}\n", "- [ ] 買牛奶和蛋 {task, 家務}\n\n會議記錄今天沒有結論\n", "買牛奶和蛋");
  }, 60_000);

  it("random mixed histories: no typed word lost, the same tasks, the right paragraph tags", async () => {
    await checkAsync(fc.asyncProperty(fc.array(mixedStep, { minLength: 4, maxLength: 16, size: "max" }), play), 20);
  }, 600_000);
});
