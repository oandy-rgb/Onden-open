// Direct write for an AI only shrinks (docs/agents/decisions-ai-collaboration.md「誰只能提建議」; decisions/ai-runtimes.md).
//
// An AI actor writes a note directly only when its row says write_mode = 'apply'; everything else is turned into a
// pending suggestion by mutate(). This file tests that through the REAL assembled app (app.ts), with real bearer
// tokens, in three parts:
//
//   1. every way in, found by trying: each write route of the app (the request table of the write sweep, sweepWriteBodies.ts)
//      is sent as the workspace owner three times — as the sweep sends it, with a direct-write choice added to its
//      body, and aimed at an AI instead of a person — and any AI that is new in the workspace, or that went from
//      suggest to apply, is a door. The doors found must be EXACTLY the checked-in list (guards/aiDirectWriteDoors.ts,
//      ratchet:list: it only shrinks). A control proves the probe sees a door when one is opened, and sees none
//      when the product creates an AI.
//   2. each direct-write role that exists (one per door) writes what it is meant to — a note in a space it is in —
//      and is refused for what is outside it: a note in a space it is not in, a token that may only read, the
//      site's publish. The same role set back to suggest turns the same write into a suggestion (negative control).
//   3. who may open the door: not the AI's own token, not a member who is not the owner.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { getRestoreJob } from "../services/backupRestoreJobs.js";
import { configureRunner, setRunnerEnabled } from "../services/agentSessions.js";
import { createNote } from "../services/noteCreate.js";
import { DIRECT_WRITE_DOORS } from "./guards/aiDirectWriteDoors.js";
import { startFakeMessagesService } from "./helpers/fakeMessagesService.js";
import { freshWorkspace } from "./helpers/roundTripWorld.js";
import { mountedRoutes, type MountedRoute } from "./helpers/appRoutes.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { SWEEP_SECRET_KEY, buildSweepObjects, fieldsUsed, type SweepSide } from "./helpers/sweepWriteWorld.js";
import { WRITE_CONTENT, type SweepRequest } from "./helpers/sweepWriteBodies.js";
import { workspaceSwitch } from "./helpers/workspaceSwitch.js";

registerShippedModules();

const session = vi.hoisted(() => ({ externalId: null as string | null }));
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (session.externalId ? { user: { id: session.externalId, name: "Owner", email: `${session.externalId}@doors.test` } } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {}, internalAdapter: { findAccounts: async () => [] } }),
  },
}));
vi.mock("../db.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});
vi.mock("../services/workspaceId.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});

const { app } = await import("../app.js");
const enabled = isTestDatabase();
const STAMP = `${Date.now()}`;

type Who = { ws: string; ext: string | null };
type Sent = { status: number; body: any; text: string };

/** One request through the real app: as the owner (a signed-in session) or as whoever holds `bearer`. */
async function send(who: Who, method: string, path: string, init: { json?: unknown; bearer?: string; raw?: { bytes: Uint8Array; contentType: string }; ext?: string | null } = {}): Promise<Sent> {
  workspaceSwitch.ws = who.ws;
  session.externalId = init.bearer ? null : init.ext === undefined ? who.ext : init.ext;
  const headers: Record<string, string> = {};
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  let body: BodyInit | undefined;
  if (init.raw) { headers["content-type"] = init.raw.contentType; body = init.raw.bytes as unknown as BodyInit; }
  else if (init.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(init.json); }
  try {
    const res = await app.request(path, { method, headers, body });
    const text = Buffer.from(await res.arrayBuffer()).toString("utf8");
    let parsed: unknown = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, text };
  } finally { session.externalId = null; }
}
const ok = (r: Sent) => r.status >= 200 && r.status < 300;

/** The AI actors of a workspace and how each writes. */
const aiModes = async (ws: string) => new Map((await q<{ id: string; write_mode: string }>(
  `SELECT id::text, write_mode FROM actors WHERE workspace_id = $1 AND type = 'agent'`, [ws])).rows.map((r) => [r.id, r.write_mode]));

/** Run `act`; the AIs it made direct-write: new with apply, or switched from suggest to apply. */
async function newDirectWriters(ws: string, act: () => Promise<unknown>): Promise<string[]> {
  const before = await aiModes(ws);
  await act();
  await awaitAllDispatchers();
  return [...await aiModes(ws)].filter(([id, mode]) => mode === "apply" && before.get(id) !== "apply").map(([id]) => id);
}

describe.skipIf(!enabled)("AI direct write: the ways in (real app, DB)", { timeout: 300_000 }, () => {
  let D: SweepSide & { ext: string };
  let aiService: Awaited<ReturnType<typeof startFakeMessagesService>>;

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY;
    aiService = await startFakeMessagesService();
    process.env.ONDEN_AI_BASE_URL_OVERRIDE = aiService.url;
    const w = await freshWorkspace("doors");
    await setModulesOn(w.ws, null);
    const ext = `doors-${STAMP}`;
    await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [w.actor.id, ext]);
    D = { ws: w.ws, owner: w.actor, ownerExternalId: ext, ext };
  }, 120_000);
  afterAll(async () => {
    workspaceSwitch.ws = ""; delete process.env.ONDEN_SECRET_KEY; delete process.env.ONDEN_AI_BASE_URL_OVERRIDE;
    await aiService?.close();
  });

  // ── 1. every way in ────────────────────────────────────────────────────────

  it("control: the probe sees a direct-write AI that appears, and none when the product makes an AI", async () => {
    // Its own workspace: the sweep below transfers ownership in D, and a refused request would also leave "no new writer".
    const C = (await world("control")).who;
    // an AI made the way the product makes one: suggest-only, so no door. The request must have been accepted:
    // a refused one also leaves no new writer, which would make "none" mean nothing.
    const made201 = async (path: string, json: unknown) => { const r = await send(C, "POST", path, { json }); expect(r.status, r.text).toBe(201); };
    expect(await newDirectWriters(C.ws, () => made201("/api/actors", { name: `Control ${randomUUID().slice(0, 6)}`, type: "agent" }))).toEqual([]);
    expect(await newDirectWriters(C.ws, () => made201("/api/ai/roles", { name: `Control ${randomUUID().slice(0, 6)}`, connection: { kind: "mcp" } }))).toEqual([]);
    expect((await aiModes(C.ws)).size).toBe(2);
    // the same AI made by a path that writes the mode directly, as a new way in would
    const opened = await newDirectWriters(C.ws, () => q(`INSERT INTO actors (workspace_id, name, type, write_mode) VALUES ($1, 'Opened', 'agent', 'apply')`, [C.ws]));
    expect(opened).toHaveLength(1);
    // and an upgrade of an existing suggest AI
    const made = await send(C, "POST", "/api/actors", { json: { name: `Upgrade ${randomUUID().slice(0, 6)}`, type: "agent" } });
    expect(made.status, made.text).toBe(201);
    const flipped = await newDirectWriters(C.ws, () => q(`UPDATE actors SET write_mode = 'apply' WHERE id = $1`, [made.body.id]));
    expect(flipped).toEqual([made.body.id]);
  });

  it("every write route of the app, tried as the owner, opens exactly the doors on the list", async () => {
    const routes = mountedRoutes(app, (m) => ["POST", "PUT", "PATCH", "DELETE"].includes(m)).filter((r) => !r.path.startsWith("/api/auth"));
    const keyOf = (r: MountedRoute) => `${r.method} ${r.path}`;
    const found = new Map<string, string[]>();
    const tried: string[] = [];
    // The owner transfer goes last: after it D's caller is no longer the owner, and a route tried later would be tried as a non-owner.
    const ownerTransferLast = [...routes].sort((a, b) => Number(keyOf(a).includes("owner-transfer")) - Number(keyOf(b).includes("owner-transfer")));
    for (const route of ownerTransferLast) {
      const content = WRITE_CONTENT[keyOf(route)];
      if (!content) continue;
      const own = await buildSweepObjects(D, "doors", fieldsUsed(content));
      // the sweep's AI was made by a fixture (column default, direct write): make it suggest-only so that a flip is seen
      if (own.agent) await q(`UPDATE actors SET write_mode = 'suggest' WHERE id = $1`, [own.agent]);
      const requests = ([] as SweepRequest[]).concat(content(own, own));
      for (const req of requests) {
        // aimed at an AI where the request names a person
        const atTheAi = Object.fromEntries(Object.entries(req.params ?? {}).map(([k, v]) => [k, v === own.member && own.agent ? own.agent : v]));
        // The body also asks for a direct write, under each name the product has used, one at a time (a body with a field a route
        // does not know is refused whole, which would hide a route that takes the other name).
        const variants: SweepRequest[] = [
          req,
          ...ASKS.flatMap((ask) => [{ ...req, json: asked(req.json, ask) }, { ...req, json: asked(req.json, ask), params: atTheAi }]),
        ];
        for (const variant of variants) {
          const doors = await newDirectWriters(D.ws, async () => {
            const path = fill(route.path, variant.params) + (variant.query ? `?${new URLSearchParams(variant.query)}` : "");
            const res = await send(D, route.method, path, { json: variant.json, raw: variant.raw });
            if (res.status === 202 && res.body?.job?.id) await finishRestore(D, res.body.job.id);
          });
          tried.push(keyOf(route));
          if (doors.length) found.set(keyOf(route), [...(found.get(keyOf(route)) ?? []), ...doors]);
        }
      }
    }
    const withContent = routes.map(keyOf).filter((k) => WRITE_CONTENT[k]);
    expect([...new Set(tried)].sort(), "the probe tried every write route that has a request").toEqual([...new Set(withContent)].sort());
    expect(withContent.length, "the probe reached routes at all").toBeGreaterThan(0);
    const listedRoutes = Object.keys(DIRECT_WRITE_DOORS).filter((k) => /^(POST|PUT|PATCH|DELETE) \//.test(k)).sort();
    expect([...found.keys()].sort(), "a way in that is not on the list (guards/aiDirectWriteDoors.ts), or a listed one that no longer opens (remove it)").toEqual(listedRoutes);
  });
});

/** The two names the product has had for the choice (the column, and the owner's page). A new door that takes another field name is not seen: add the name here. */
const ASKS = ["write_mode", "review_rule"] as const;
/** The body as the sweep builds it, plus a request for a direct write under one name. */
function asked(json: unknown, ask: (typeof ASKS)[number]): unknown {
  return json && typeof json === "object" && !Array.isArray(json) ? { ...json, [ask]: "apply" } : json;
}
function fill(route: string, params: Record<string, string> = {}): string {
  return route.replace(/:([A-Za-z_]+)(?:\{[^}]*\})?/g, (_m, name: string) => encodeURIComponent(params[name] ?? "x"));
}
async function finishRestore(who: Who, jobId: string): Promise<void> {
  const owner = (await q<{ owner_actor_id: string }>(`SELECT owner_actor_id::text FROM workspaces WHERE id = $1`, [who.ws])).rows[0]!.owner_actor_id;
  for (let waited = 0; waited < 60_000; waited += 50) {
    const job = await getRestoreJob(owner, jobId);
    if (!job || job.status !== "running") return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the restore job did not finish within 60s");
}

// ── 2 and 3: the roles themselves ─────────────────────────────────────────────

type Role = { actorId: string; token: string };
type World = {
  who: Who; owner: Awaited<ReturnType<typeof freshWorkspace>>["actor"];
  inSpace: string; outSpace: string;
  note: (markdown: string, space: string) => Promise<string>;
  body: (id: string) => Promise<string>;
};

async function world(label: string): Promise<World> {
  const w = await freshWorkspace(label);
  await setModulesOn(w.ws, null);
  const ext = `${label}-${STAMP}-${randomUUID().slice(0, 6)}`;
  await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [w.actor.id, ext]);
  // two shared spaces; "AI can read" is on in both, so the only difference is where the AI is a member
  const inSpace = await makeSpace(w.ws, `in ${label}`, [{ id: w.actor.id, permission: "edit" }]);
  const outSpace = await makeSpace(w.ws, `out ${label}`, [{ id: w.actor.id, permission: "edit" }]);
  const note = async (markdown: string, space: string) =>
    (await createNote({ actor: w.actor, workspaceId: w.ws, title: `n ${randomUUID().slice(0, 6)}`, markdown, spaceId: space, event: { uiContext: "test" } })).node.id as string;
  const body = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  return { who: { ws: w.ws, ext }, owner: w.actor, inSpace, outSpace, note, body };
}

/** An AI made on Settings › AI (the real route), with the connection code it returns once. It stands in `inSpace` only. */
async function madeOnTheAiPage(w: World, name: string): Promise<Role> {
  const made = await send(w.who, "POST", "/api/ai/roles", { json: { name, connection: { kind: "mcp", key_name: `${name} code` } } });
  expect(made.status, made.text).toBe(201);
  const actorId = made.body.actor_id as string;
  // it joined every shared space that lets AI read; keep it to `inSpace` (a view of what "meant to write" is)
  await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id <> $2`, [actorId, w.inSpace]);
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit') ON CONFLICT (space_id, actor_id) DO UPDATE SET permission = 'edit'`, [w.inSpace, actorId]);
  return { actorId, token: made.body.token as string };
}

/** The AI the owner switches to 「直接改」: the one door the product still has. */
async function switchedByTheOwner(w: World, name: string): Promise<Role> {
  const role = await madeOnTheAiPage(w, name);
  expect((await send(w.who, "PATCH", `/api/ai/roles/${role.actorId}`, { json: { review_rule: "apply" } })).status).toBe(200);
  return role;
}

/** An AI that existed before suggestions (migration 149): a row with the column default, given a connection code by the owner. */
async function legacy(w: World, name: string): Promise<Role> {
  const row = await persistActor(w.who.ws, { id: "", name, type: "agent", role: "editor" });
  await q(`UPDATE space_members SET permission = 'edit' WHERE actor_id = $1 AND space_id = $2`, [row.id, w.inSpace]);
  await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id <> $2`, [row.id, w.inSpace]);
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit') ON CONFLICT (space_id, actor_id) DO NOTHING`, [w.inSpace, row.id]);
  // it answers to an @name, as the AIs of that time did, so the owner's page can switch it back
  await configureRunner(w.who.ws, row.id, { handle: `old${randomUUID().slice(0, 6)}` }, { actor: w.owner });
  await setRunnerEnabled(w.who.ws, row.id, true, { actor: w.owner });
  const minted = await send(w.who, "POST", `/api/actors/${row.id}/tokens`, { json: { name: "legacy code", access: "write" } });
  expect(minted.status, minted.text).toBe(201);
  return { actorId: row.id, token: minted.body.token as string };
}

/** One role per door of the list: the test below runs for each, and a door without a maker fails. */
const MAKERS: Record<string, (w: World, name: string) => Promise<Role>> = {
  "PATCH /api/ai/roles/:actor_id": switchedByTheOwner,
  "legacy: an AI made before suggestions (migration 149)": legacy,
};

const editWith = (token: string, id: string, current: string, markdown: string) =>
  (w: World) => send(w.who, "POST", "/api/mcp/tools/updateNode", { bearer: token, json: { args: { id, markdown, base_markdown: current } } });
const suggestionsOf = async (nodeId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_edit_suggestions WHERE node_id = $1`, [nodeId])).rows[0]!.n;
const editorOf = async (nodeId: string) => (await q<{ actor_id: string }>(
  `SELECT actor_id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY id DESC LIMIT 1`, [nodeId])).rows[0]?.actor_id;

describe.skipIf(!enabled)("AI direct write: each direct-write role writes what it is meant to and nothing else (real app, DB)", { timeout: 240_000 }, () => {
  beforeAll(() => { process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY; });
  afterAll(() => { workspaceSwitch.ws = ""; delete process.env.ONDEN_SECRET_KEY; });

  it("every door on the list has a role made through it, and every maker is for a listed door", () => {
    expect(Object.keys(MAKERS).sort()).toEqual(Object.keys(DIRECT_WRITE_DOORS).sort());
  });

  for (const [door, make] of Object.entries(MAKERS)) {
    describe(door, () => {
      it("writes a note in its own space directly, as itself", async () => {
        const w = await world("meant");
        const role = await make(w, `Direct ${randomUUID().slice(0, 6)}`);
        const id = await w.note("before\n", w.inSpace);
        const res = await editWith(role.token, id, "before\n", "after\n")(w);
        expect(res.status, res.text).toBe(200);
        expect(await w.body(id)).toBe("after\n");
        expect(await editorOf(id)).toBe(role.actorId);
        expect(await suggestionsOf(id)).toBe(0);
      });

      it("is refused for a note in a space it is not in: the note stays as it was", async () => {
        const w = await world("outside");
        const role = await make(w, `Direct ${randomUUID().slice(0, 6)}`);
        const outside = await w.note("private\n", w.outSpace);
        const res = await editWith(role.token, outside, "private\n", "taken\n")(w);
        expect(ok(res), res.text).toBe(false);
        expect(await w.body(outside)).toBe("private\n");
        expect(await suggestionsOf(outside)).toBe(0);
      });

      it("a token that may only read cannot write, though the role may; and the token cannot publish the site", async () => {
        const w = await world("readonly");
        const role = await make(w, `Direct ${randomUUID().slice(0, 6)}`);
        const id = await w.note("before\n", w.inSpace);
        const readOnly = await send(w.who, "POST", `/api/actors/${role.actorId}/tokens`, { json: { name: "read only", access: "read" } });
        expect(readOnly.status, readOnly.text).toBe(201);
        const refused = await editWith(readOnly.body.token, id, "before\n", "after\n")(w);
        expect(ok(refused), refused.text).toBe(false);
        expect(await w.body(id)).toBe("before\n");
        // the same body from the full token does write: the refusal above is the token's, not a broken request
        expect((await editWith(role.token, id, "before\n", "after\n")(w)).status).toBe(200);
        const published = await send(w.who, "POST", "/api/publish", { bearer: role.token, json: { title: "Site" } });
        expect([401, 403], published.text).toContain(published.status);
      });

      it("set back to suggest, the same write becomes a suggestion and the note is untouched", async () => {
        const w = await world("back");
        const role = await make(w, `Direct ${randomUUID().slice(0, 6)}`);
        const id = await w.note("before\n", w.inSpace);
        expect((await send(w.who, "PATCH", `/api/ai/roles/${role.actorId}`, { json: { review_rule: "suggest" } })).status).toBe(200);
        const res = await editWith(role.token, id, "before\n", "proposed\n")(w);
        expect(res.status, res.text).toBe(200);
        expect(await w.body(id)).toBe("before\n");
        expect(await suggestionsOf(id)).toBe(1);
      });
    });
  }
});

describe.skipIf(!enabled)("AI direct write: who may open the door (real app, DB)", { timeout: 120_000 }, () => {
  beforeAll(() => { process.env.ONDEN_SECRET_KEY = SWEEP_SECRET_KEY; });
  afterAll(() => { workspaceSwitch.ws = ""; delete process.env.ONDEN_SECRET_KEY; });

  it("a new AI starts suggest-only and its own token cannot switch it; neither can a member who is not the owner", async () => {
    const w = await world("who");
    const role = await madeOnTheAiPage(w, `Fresh ${randomUUID().slice(0, 6)}`);
    const id = await w.note("before\n", w.inSpace);
    const mode = async () => (await q<{ write_mode: string }>(`SELECT write_mode FROM actors WHERE id = $1`, [role.actorId])).rows[0]!.write_mode;
    expect(await mode()).toBe("suggest");
    // its own token
    const own = await send(w.who, "PATCH", `/api/ai/roles/${role.actorId}`, { bearer: role.token, json: { review_rule: "apply" } });
    expect(ok(own), own.text).toBe(false);
    expect(await mode()).toBe("suggest");
    // a member who can edit the same space but is not the owner
    const member = await persistActor(w.who.ws, { id: "", name: "Member", type: "human", role: "editor" });
    const memberExt = `member-${STAMP}-${randomUUID().slice(0, 6)}`;
    await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [member.id, memberExt]);
    const byMember = await send(w.who, "PATCH", `/api/ai/roles/${role.actorId}`, { ext: memberExt, json: { review_rule: "apply" } });
    expect(ok(byMember), byMember.text).toBe(false);
    expect(await mode()).toBe("suggest");
    // control: the owner can, and then the AI writes (so the refusals above were about who asked)
    expect((await send(w.who, "PATCH", `/api/ai/roles/${role.actorId}`, { json: { review_rule: "apply" } })).status).toBe(200);
    expect(await mode()).toBe("apply");
    expect((await send(w.who, "POST", "/api/mcp/tools/updateNode", { bearer: role.token, json: { args: { id, markdown: "after\n", base_markdown: "before\n" } } })).status).toBe(200);
  });

  it("with the AI feature switched off, a direct-write AI's token writes nothing (decisions/ai-is-a-module.md)", async () => {
    const w = await world("moduleoff");
    const role = await switchedByTheOwner(w, `Off ${randomUUID().slice(0, 6)}`);
    const id = await w.note("before\n", w.inSpace);
    expect((await editWith(role.token, id, "before\n", "while on\n")(w)).status).toBe(200); // control: on, it writes
    expect((await send(w.who, "PATCH", "/api/workspace/modules", { json: { module: "ai", imported: false } })).status).toBe(200);
    const res = await editWith(role.token, id, "while on\n", "while off\n")(w);
    expect(ok(res), res.text).toBe(false);
    expect(await w.body(id)).toBe("while on\n");
  });

  it("the native System actor is never a role the owner can hand a token", async () => {
    const w = await world("system");
    const system = await q<{ id: string }>(
      `INSERT INTO actors (workspace_id, name, type, external_id) VALUES ($1, 'System', 'agent', 'system') ON CONFLICT (workspace_id, external_id) DO UPDATE SET name = 'System' RETURNING id::text`, [w.who.ws]);
    const minted = await send(w.who, "POST", `/api/actors/${system.rows[0]!.id}/tokens`, { json: { name: "x", access: "write" } });
    expect(ok(minted), minted.text).toBe(false);
  });
});
