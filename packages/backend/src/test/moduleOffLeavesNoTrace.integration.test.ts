import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
// "A feature switched off leaves no trace" (docs/decisions/no-feature-freeze.md), kept as a test. Every module the owner can switch off is switched
// off through the real API of the real app (PATCH /api/workspace/modules), and then:
//   writes      its routes refuse a write (409 module_not_imported),
//   offered     the workspace's module list and the agent tools no longer offer it,
//   background  what it does on its own (scheduler, outbox) does nothing for the workspace,
//   outbound    and no request leaves the server for it (fetch is stubbed, zero calls).
// Each check has a control: the same thing with the module on does happen, so a silent check cannot pass for the wrong reason.
// A module that still leaves a trace is on helpers/moduleOffTraces.ts (pinned with `it.fails`; the list only shrinks).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
let sessionExternalId: string | null = null;
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (sessionExternalId ? { user: { id: sessionExternalId, name: sessionExternalId, email: `${sessionExternalId}@off.test` } } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
// The embedding model is not loaded in a test: what matters is whether the effect asks for it.
const embedded: string[] = [];
vi.mock("../services/embeddings.js", async (original) => ({
  ...await original<typeof import("../services/embeddings.js")>(),
  embedNode: vi.fn(async (_ws: string, nodeId: string) => { embedded.push(nodeId); }),
}));

import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { MODULES } from "../modules/index.js";
import { drainOutbox, enqueueEffect } from "../services/outbox.js";
import { toolsOfferedIn } from "../services/agentTools/index.js";
import { enqueueDueRssFetches } from "../modules/rss/fetch.js";
import { __setCalendarFetchForTests, refreshDueCalendars } from "../modules/external_calendars/refresh.js";
import { drainDueTasks } from "../modules/tasks/scheduler.js";
import { OFF_CHECKS, TRACES_LEFT, type OffCheck } from "./helpers/moduleOffTraces.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();
const { app } = await import("../app.js");

/** The modules the owner can switch off: in the library, not always on (a view layout and the whiteboard have no switch). */
const SWITCHABLE = MODULES.filter((m) => m.library && !m.library.alwaysOn && !m.viewLayout && !m.noteViewLayout);

const fetchCalls: string[] = [];
/** Downloads the calendar module asked for (its test seam replaces the network). */
const downloads: string[] = [];

describe.skipIf(!isTestDatabase())("a module switched off leaves no trace", () => {
  let owner = "";
  let space = "";
  let note = "";

  const call = async (method: string, path: string, json?: unknown): Promise<Response> => {
    sessionExternalId = "off-owner";
    try {
      return await app.request(path, { method, headers: json !== undefined ? { "content-type": "application/json" } : {}, body: json !== undefined ? JSON.stringify(json) : undefined });
    } finally { sessionExternalId = null; }
  };
  const setModule = async (module: string, imported: boolean) => {
    const res = await call("PATCH", "/api/workspace/modules", { module, imported });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  // A module that needs another (skills needs ai) is turned on after it.
  const turnOnEverything = async () => { for (const m of [...SWITCHABLE].sort((a, b) => (a.library?.requires?.length ?? 0) - (b.library?.requires?.length ?? 0))) await setModule(m.id, true); };
  const bootstrapModules = async (): Promise<string[]> => {
    const res = await call("GET", "/api/bootstrap");
    expect(res.status).toBe(200);
    return ((await res.json()) as { workspace: { modules: string[] } }).workspace.modules;
  };

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = "ab".repeat(32);
    __setCalendarFetchForTests(async (url) => { downloads.push(url); return { status: 200, text: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" }; });
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => { fetchCalls.push(String(input)); throw new Error("no network in a test"); }));
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Module off', $1) RETURNING id::text`, [`module-off-${randomUUID()}`])).rows[0]!.id;
    expect((await call("GET", "/api/spaces")).status).toBe(200); // the first person to sign in owns the workspace
    owner = (await q<{ id: string }>(`SELECT id::text FROM actors WHERE workspace_id = $1 AND external_id = 'off-owner'`, [WS])).rows[0]!.id;
    space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
    note = ((await (await call("POST", "/api/nodes", { title: "Module off note", markdown: "- [ ] 每週任務 {task}\n", space_id: space })).json()) as { id: string }).id;
  });
  afterAll(() => { vi.unstubAllGlobals(); __setCalendarFetchForTests(null); delete process.env.ONDEN_SECRET_KEY; });

  it("the modules under test are the ones the code says can be switched off", () => {
    expect(SWITCHABLE.map((m) => m.id).sort()).toEqual(["ai", "daily", "explainers", "external_calendars", "map", "review", "rss", "semantic", "skills", "tasks", "website"]);
  });

  /** Tests run in any order: start each from no leftovers of another test's planted work. */
  const clean = async () => {
    await seedQ(`DELETE FROM rss_subscriptions WHERE workspace_id = $1`, [WS]);
    await seedQ(`DELETE FROM external_calendars WHERE workspace_id = $1`, [WS]);
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [WS]);
    embedded.length = 0;
  };

  /** The module's own work, planted for the workspace: `run` returns how much of it happened. */
  type Background = { plant: () => Promise<unknown>; run: () => Promise<number> };
  const outboxRows = async (kind: string) => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM outbox WHERE workspace_id = $1 AND effect_kind = $2`, [WS, kind])).rows[0]!.n);
  const BACKGROUND: Record<string, Background> = {
    rss: {
      plant: () => seedQ(`INSERT INTO rss_subscriptions (workspace_id, space_id, title, url, created_by_actor_id) VALUES ($1, $2, 'feed', 'https://feed.invalid/rss.xml', $3)`, [WS, space, owner]),
      run: async () => { await enqueueDueRssFetches(); await drainOutbox({ workspaceId: WS }); return outboxRows("rss_fetch"); },
    },
    external_calendars: {
      // Saved through the real route while the module is on (the address is encrypted by the server); the download is a counted stand-in.
      plant: async () => {
        const res = await call("POST", "/api/external-calendars", { name: "cal", color: "#aabbcc", url: `https://cal.invalid/${randomUUID()}.ics` });
        expect(res.status, await res.clone().text()).toBe(201);
        await seedQ(`UPDATE external_calendars SET last_attempt_at = NULL WHERE workspace_id = $1`, [WS]);
        downloads.length = 0;
      },
      run: async () => { await refreshDueCalendars(); return downloads.length; },
    },
    tasks: {
      plant: async () => {
        const task = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1 AND hidden`, [note])).rows[0]!.id;
        const res = await call("PATCH", `/api/tasks/${task}`, { when_date: "2020-01-06", recur: "1w" });
        expect(res.status, await res.clone().text()).toBe(200);
      },
      // What the scheduler did to THIS workspace's tasks (their rows and their dates): its own count is of every workspace in the database, and
      // the files of a shard share one (a repeating task another file left due is rolled, rightly, by the same call).
      run: async () => {
        const tasksNow = async () => (await q<{ s: string }>(
          `SELECT COALESCE(string_agg(n.id::text || '=' || COALESCE(a.key, '') || ':' || COALESCE(a.value, ''), ',' ORDER BY n.id, a.key), '') AS s
             FROM content_nodes n LEFT JOIN node_attributes a ON a.node_id = n.id WHERE n.workspace_id = $1 AND n.hidden`, [WS])).rows[0]!.s;
        const before = await tasksNow();
        await drainDueTasks();
        return (await tasksNow()) === before ? 0 : 1;
      },
    },
    semantic: {
      plant: () => enqueueEffect({ workspaceId: WS, kind: "embed", dedupKey: `embed:${note}:${randomUUID()}`, payload: { workspaceId: WS, nodeId: note, text: "text" } }),
      run: async () => { embedded.length = 0; await drainOutbox({ workspaceId: WS }); return embedded.length; },
    },
    website: {
      plant: async () => { /* a note taken off the site: the hook files the re-push */ },
      run: async () => {
        await q(`DELETE FROM outbox WHERE workspace_id = $1`, [WS]);
        const res = await call("PUT", `/api/nodes/${note}/attributes/_published`, { value: "true" });
        expect(res.status, await res.clone().text()).toBe(200);
        return Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM outbox WHERE workspace_id = $1 AND effect_kind IN ('pages_push', 'site_bundle', 'site_rebuild')`, [WS])).rows[0]!.n);
      },
    },
  };

  it("every module that works in the background has its work planted here", () => {
    const withWork = SWITCHABLE.filter((m) => m.startBackground || (m.outboxEffects ?? []).length > 0).map((m) => m.id).sort();
    expect(Object.keys(BACKGROUND).sort()).toEqual(withWork);
  });

  /** Pin a cell: a trace the list admits to must still be there, anything else must hold. */
  const cell = (module: string, check: OffCheck, body: () => Promise<void>) => {
    const reason = TRACES_LEFT[`${module}|${check}`];
    if (reason) itFailsBecause(/website acted for a workspace that switched it off/)(`${check}: ${reason}`, body);
    else it(check, body);
  };

  const offChecksFor = (id: string, mod: (typeof SWITCHABLE)[number]): Record<OffCheck, () => Promise<void>> => ({
      writes: async () => {
        await turnOnEverything();
        await setModule(id, false);
        for (const prefix of mod.routePrefixes ?? []) {
          const path = `${prefix.replace(":id", randomUUID())}/off-probe`;
          for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const res = await call(method, path, {});
            expect(res.status, `${method} ${path}`).toBe(409);
            expect(await res.json()).toEqual({ error: "module_not_imported", module: id });
          }
        }
      },
      offered: async () => {
        await turnOnEverything();
        await setModule(id, false);
        expect(await bootstrapModules()).not.toContain(id);
        const offered = (await toolsOfferedIn(WS)).map((t) => t.name);
        for (const tool of mod.agentTools ?? []) expect(offered, `agent tool ${tool.name}`).not.toContain(tool.name);
        // The built-in tools (searching and editing notes) are offered only where the module that gates them is on.
        if (mod.gatesCoreAgentTools) expect(offered).not.toContain("searchNodes");
      },
      background: async () => {
        await clean();
        await turnOnEverything();
        const work = BACKGROUND[id];
        if (!work) return; // no background work (asserted above)
        await work.plant();
        await setModule(id, false);
        expect(await work.run(), `${id} acted for a workspace that switched it off`).toBe(0);
      },
      outbound: async () => {
        await clean();
        await turnOnEverything();
        const work = BACKGROUND[id];
        await work?.plant();
        await setModule(id, false);
        fetchCalls.length = 0;
        await work?.run();
        await call("POST", `${(mod.routePrefixes ?? ["/api/none"])[0]!.replace(":id", randomUUID())}/off-probe`, {});
        expect(fetchCalls, `${id} reached out while off`).toEqual([]);
      },
    });

  it("every module the owner can switch off leaves no trace: writes refused, no longer offered, no background work, nothing sent out (except the listed traces)", async () => {
    for (const mod of SWITCHABLE) {
      const checks = offChecksFor(mod.id, mod);
      for (const check of OFF_CHECKS) {
        if (TRACES_LEFT[`${mod.id}|${check}`]) continue; // pinned with it.fails below
        await checks[check]();
      }
    }
  }, 30_000); // every module times every check, each against the database: a few seconds alone, more beside other files

  describe.each(SWITCHABLE.map((m) => [m.id, m] as const))("%s", (id, mod) => {
    const offChecks = offChecksFor(id, mod);
    for (const check of OFF_CHECKS) cell(id, check, offChecks[check]);

    // Controls: with the module on, the same things do happen, so the checks above are not silent for another reason.
    it("control: with the module on it is offered, and its background work acts", async () => {
      await turnOnEverything();
      expect(await bootstrapModules()).toContain(id);
      const offered = (await toolsOfferedIn(WS)).map((t) => t.name);
      for (const tool of mod.agentTools ?? []) expect(offered, `agent tool ${tool.name}`).toContain(tool.name);
      if (mod.gatesCoreAgentTools) expect(offered).toContain("searchNodes");
      const work = BACKGROUND[id];
      if (work) {
        await clean();
        await work.plant();
        expect(await work.run(), `${id} does nothing even when on: the background check proves nothing`).toBeGreaterThan(0);
      }
    });
    it("control: with the module on a write to its routes is not refused as 'module not imported'", async () => {
      await turnOnEverything();
      for (const prefix of mod.routePrefixes ?? []) {
        const res = await call("DELETE", `${prefix.replace(":id", randomUUID())}/off-probe`, {});
        expect(await res.clone().text()).not.toContain("module_not_imported");
      }
    });
  });
});
