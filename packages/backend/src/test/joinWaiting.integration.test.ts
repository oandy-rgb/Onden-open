// A database waiting for another device's notes (services/stampedJoin.ts, the head of that file; `waiting` in GET /api/snapshot/readiness): a host that offers a join makes
// nothing on its own while the database is still empty, and the server's judgement of "empty" is the same as before: the first thing the PERSON
// writes (opening today's note, one typed character, a setting of their own) ends the wait and the join is refused with `join_not_empty`. A host that
// offers nothing never waits (an ordinary first open still gets its today's note, the browser shell its sample notes). Each case on a fresh node (a PGlite
// or a database of the real server: helpers/distSim/postgresNodes.ts), through the routes the app calls.
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import meRouter from "../routes/me.js";
import { actorForSession } from "../services/actors.js";
import { offerJoinHere } from "../services/joinOffers.js";
import { getWorkspaceId, withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { apiOnError } from "../httpError.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { makeCaller, openNode, snapshotApp } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { buildBootstrap } from "../services/sync/bootstrap.js";

let offered = false;
offerJoinHere(() => offered);

const nodes: RealNode[] = [];
/** A fresh install with its one person signed in for the first time (the product's own first sign-in). */
async function freshDevice(name: string): Promise<{ node: RealNode; person: ActorCtx }> {
  const node = await openNode(name);
  nodes.push(node);
  const person = await onNode(node, async () => actorForSession({ id: `login-of-${name}`, name: "Owner", email: `${name}@example.test` }, await getWorkspaceId()));
  return { node, person };
}
const readiness = async (person: ActorCtx) => (await snapshotApp(person).request("/api/snapshot/readiness")).json() as Promise<Record<string, unknown>>;
function prefsApp(person: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", person); await next(); });
  app.route("/api/me", meRouter);
  return app;
}
const NOTHING_HELD = { own_notes: 0, trash: 0, own_tags: 0, spaces: 0, files: 0, prefs: 0 };

describe.skipIf(!isTestDatabase())("a database waiting for another device's notes", () => {
  afterAll(async () => { for (const node of nodes) await node.close(); });

  it("waits only where a join is offered, and only while nothing of the person's is in it", async () => {
    const { node, person } = await freshDevice("waiting");
    await onNode(node, async () => {
      offered = false;
      expect(await readiness(person)).toEqual({ ready: true, holds: NOTHING_HELD, waiting: false });
      offered = true;
      expect(await readiness(person)).toEqual({ ready: true, holds: NOTHING_HELD, waiting: true });
    });
  }, 120_000);

  it("plants no example notes while it waits: bootstrap's example_seed_eligible is false there, true where nothing is offered", async () => {
    const { node, person } = await freshDevice("examples");
    await onNode(node, async () => {
      // A fresh node holds the built-in tags its migrations seed, and those rows alone already make bootstrap answer "not empty". Taken
      // out here (none is the person's: the database still waits) so the answer turns on the wait alone, as for a workspace with no rows.
      await withTransaction(() => db.deleteFrom("content_nodes").execute());
      const eligible = async () => (await buildBootstrap(person, await getWorkspaceId(), { slimBodies: true })).example_seed_eligible;
      offered = false;
      expect(await readiness(person)).toEqual({ ready: true, holds: NOTHING_HELD, waiting: false });
      expect(await eligible()).toBe(true);
      offered = true;
      expect(await readiness(person)).toEqual({ ready: true, holds: NOTHING_HELD, waiting: true });
      expect(await eligible()).toBe(false);
    });
  }, 120_000);

  it("today's note the person opens, and one character typed into it, end the wait: the join is refused", async () => {
    const { node, person } = await freshDevice("typed");
    await onNode(node, async () => {
      offered = true;
      const call = makeCaller(person);
      const today = await call("POST", "/api/nodes", { title: new Date().toISOString().slice(0, 10), markdown: "" });
      const id = today.id ?? today.node?.id;
      expect(id).toBeTruthy();
      await call("PATCH", `/api/nodes/${id}`, { markdown: "a" });
      expect(await readiness(person)).toMatchObject({ ready: false, code: "join_not_empty", holds: { own_notes: 1 } });
    });
  }, 120_000);

  it("a setting the person changes ends the wait: the join is refused", async () => {
    const { node, person } = await freshDevice("setting");
    await onNode(node, async () => {
      offered = true;
      const res = await prefsApp(person).request("/api/me/prefs/timeZoneAsk", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: false }) });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await readiness(person)).toMatchObject({ ready: false, code: "join_not_empty", holds: { prefs: 1 } });
    });
  }, 120_000);
});
