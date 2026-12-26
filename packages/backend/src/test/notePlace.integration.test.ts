// A note's place (`_place`, @onden/markdown place.ts) is an ordinary reserved attribute of the note:
//   * written and removed by the attribute route (one event each), synced, undone through restoreEvent;
//   * a value the shared rule refuses is a 400, and nothing is stored;
//   * never on the published site (a frozen onden-base table naming `_place` included);
//   * kept from an AI by default: getNode (and any tool, through callTool) leaves it out, other attributes stay;
//   * kept by the backup's restore rule and the Markdown export (exportFrontmatter.test.ts, backupSystemAttrs).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { encodePlace, PLACE_ATTR } from "@onden/markdown/place";
import { pool, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import placesRouter from "../routes/places.js";
import syncRouter from "../routes/sync.js";
import { restoreEvent } from "../services/eventRestore/index.js";
import { callTool } from "../services/agentTools/index.js";
import { buildAndEnqueueSnapshot } from "../modules/website/publishing/snapshot.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import { classifySystemAttr } from "../services/backupSystemAttrs.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { turnModuleOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /_test\b/.test(database);
let workspaceId = "";
let actor: ActorCtx = { id: "place-admin", name: "Place", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/nodes", placesRouter);
app.route("/sync", syncRouter);
const send = (url: string, method: string, body?: unknown) => app.request(url, {
  method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

// Coordinates written as text the payloads would carry: a match anywhere means the place leaked.
const TAIPEI_101 = { name: "台北101", lat: 25.033964, lng: 121.564472, url: "https://maps.app.goo.gl/pQ8cR4qZ1nWj7Kx2A" };
const PLACE_VALUE = encodePlace(TAIPEI_101);
const LEAK = /121\.564472|25\.033964|maps\.app\.goo\.gl/;

const create = async (title: string, markdown = "x") => {
  const res = await send("/nodes", "POST", { title, markdown });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
};
const placeOf = async (id: string) => (await q<{ value: string }>(
  `SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, PLACE_ATTR])).rows[0]?.value;
const lastPlaceEvent = async (id: string) => (await q<{ id: string; event_type: string }>(
  `SELECT id::text, event_type FROM domain_events
    WHERE target_id = $1 AND event_type IN ('ATTRIBUTE_SET','ATTRIBUTE_DELETED') AND payload->>'key' = $2
    ORDER BY domain_events.id DESC LIMIT 1`, [id, PLACE_ATTR])).rows[0];
const cursor = async () => Number((await q<{ c: string }>(
  `SELECT coalesce(max(id),0)::text AS c FROM domain_events WHERE workspace_id = $1`, [workspaceId])).rows[0]!.c);
const placeUrl = (id: string) => `/nodes/${id}/attributes/${PLACE_ATTR}`;

describe.skipIf(!isTestDb)("a note's place (DB)", () => {
  beforeAll(async () => {
    registerShippedModules();
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Place',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });
  afterAll(async () => { await pool.end(); });

  it("is written and removed by the attribute route, one event each, synced, and undone by restoreEvent", async () => {
    const id = await create(`Trip ${randomUUID().slice(0, 6)}`);
    const since = await cursor();
    expect((await send(placeUrl(id), "PUT", { value: PLACE_VALUE })).status).toBe(200);
    expect(await placeOf(id)).toBe(PLACE_VALUE);
    const set = (await lastPlaceEvent(id))!;
    expect(set.event_type).toBe("ATTRIBUTE_SET");
    const delta = (await (await app.request(`/sync?since=${since}`)).json()) as { attributes: { upsert: Array<{ node_id: string; key: string; value: string }> } };
    expect(delta.attributes.upsert).toContainEqual(expect.objectContaining({ node_id: id, key: PLACE_ATTR, value: PLACE_VALUE }));

    // Undo the set: the note has no place again (a new operation, the history stays).
    expect(await restoreEvent(set.id, { actor, workspaceId, cascade: false })).toMatchObject({ restored: true });
    expect(await placeOf(id)).toBeUndefined();

    expect((await send(placeUrl(id), "PUT", { value: PLACE_VALUE })).status).toBe(200);
    expect((await send(placeUrl(id), "DELETE")).status).toBeLessThan(300);
    expect(await placeOf(id)).toBeUndefined();
    expect((await lastPlaceEvent(id))!.event_type).toBe("ATTRIBUTE_DELETED");
  });

  it("refuses a value the shared rule refuses, and stores nothing (control: the valid value above is stored)", async () => {
    const id = await create(`Bad place ${randomUUID().slice(0, 6)}`);
    for (const value of ["台北101", JSON.stringify({ name: "x", lat: 95, lng: 1 }), JSON.stringify({ name: "x", lat: 1, lng: 1, url: "javascript:1" })]) {
      const res = await send(placeUrl(id), "PUT", { value });
      expect(res.status, value).toBe(400);
      expect(await res.json(), value).toMatchObject({ error: "invalid_value" });
    }
    expect(await placeOf(id)).toBeUndefined();
    expect(await lastPlaceEvent(id)).toBeUndefined();
  });

  it("is kept from an AI: getNode leaves it out and keeps the other attributes", async () => {
    await turnModuleOn(workspaceId, "ai"); // the agent tools belong to the AI module
    const id = await create(`Seen by AI ${randomUUID().slice(0, 6)}`);
    expect((await send(placeUrl(id), "PUT", { value: PLACE_VALUE })).status).toBe(200);
    expect((await send(`/nodes/${id}/attributes/_color`, "PUT", { value: "#336699" })).status).toBe(200);
    // Control: the route the app reads does give the place to the person.
    expect(JSON.stringify(await (await app.request(`/nodes/${id}/attributes`)).json())).toMatch(LEAK);
    const node = await callTool("getNode", { id }, { actor, workspaceId, dryRun: false }) as { attributes: Array<{ key: string }> };
    expect(node.attributes.map((a) => a.key)).toContain("_color");
    expect(node.attributes.map((a) => a.key)).not.toContain(PLACE_ATTR);
    expect(JSON.stringify(node)).not.toMatch(LEAK);
  });

  it("is never on the published site, also when a frozen onden-base table names `_place`", async () => {
    const stamp = randomUUID().replace(/\D/g, "").slice(0, 8);
    const siteSpace = await makeSpace(workspaceId, `Site ${stamp}`, [{ id: actor.id, role: "manager" }], { publish: true, external_ai: false, backup: true });
    const tagId = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','class_tag',$2,$2,'') RETURNING id::text`, [workspaceId, `tag${stamp}`],
    )).rows[0]!.id;
    const note = async (title: string, markdown: string, attrs: Record<string, string>) => {
      const id = (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
         VALUES ($1,'manual','content',$2,$3,$4) RETURNING id::text`, [workspaceId, title, `s-${randomUUID()}`, markdown],
      )).rows[0]!.id;
      await putInSpace(id, siteSpace);
      for (const [key, value] of Object.entries({ _published: "true", ...attrs })) {
        await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,'text')`, [workspaceId, id, key, value]);
      }
      return id;
    };
    const row = await note(`Visited ${stamp}`, "We went.", { [PLACE_ATTR]: PLACE_VALUE, mood: `sunny${stamp}` });
    await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [row, tagId]);
    const base = ["```onden-base", "filters:", `  - 'file.hasTag("tag${stamp}")'`, "views:", "  - type: table", `    order: [file.name, mood, ${PLACE_ATTR}]`, "```"].join("\n");
    await note(`Table ${stamp}`, `Trips:\n\n${base}\n`, {});
    await buildAndEnqueueSnapshot(workspaceId, actor, { title: "Site", expectedHash: undefined });
    const served = JSON.stringify((await loadServedSite(workspaceId)).payload);
    // Control: the same table does carry the note's other value, so the place is missing because it is left out.
    expect(served).toContain(`sunny${stamp}`);
    expect(served).toContain(`Visited ${stamp}`);
    expect(served).not.toMatch(LEAK);
  });

  it("a pasted link is read for a note the caller may edit; another workspace's owner is refused before anything is read", async () => {
    const id = await create(`Link ${randomUUID().slice(0, 6)}`);
    const link = "https://www.google.com/maps/@25.0478,121.5170,15z";
    const own = await send(`/nodes/${id}/place-link`, "POST", { text: link });
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ ok: true, link: { name: null, lat: 25.0478, lng: 121.517, url: link } });
    // Negative control: the owner of another workspace names this note — refused (403/404), nothing of the link comes back.
    const me = actor;
    const otherWs = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Place other',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(otherWs, { id: "place-other", name: "Other", role: "admin", type: "human" });
    try {
      const other = await send(`/nodes/${id}/place-link`, "POST", { text: link });
      expect([403, 404]).toContain(other.status);
      expect(await other.text()).not.toContain("25.0478");
    } finally {
      actor = me;
    }
  });

  it("a backup restores it as the note's own (class `note`); an unknown `_` key is not restored", () => {
    expect(classifySystemAttr(PLACE_ATTR)).toBe("note");
    expect(classifySystemAttr("_place_extra")).toBe("never");
  });
});
