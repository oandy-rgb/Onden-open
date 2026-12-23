// A site's colours and note font (packages/site/src/appLook.ts): the first publish brings
// the publisher's app look, later publishes keep the site's whatever device sends them,
// the owner's choice in the website settings wins, a bad colour is the app's default, and
// an edition from before has none.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import publishRouter from "../modules/website/routes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { setChrome } from "./helpers/siteConfigFixture.js";
import { defaultDesign } from "@onden/site";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
let owner: ActorCtx = { id: "look-owner", name: "Owner", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
app.route("/api", publishRouter);
registerShippedModules();

type Look = { accent: string; paper: string; font: string };
type Site = { payload: { presentation: { design: { app_look?: Look } } } };
const post = (url: string, body: unknown) => app.request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe.skipIf(!isTestDb)("the publisher's look is frozen with the edition", () => {
  const preview = async (look?: unknown) => await (await post("/api/publish/preview", { title: "Look", ...(look !== undefined && { app_look: look }) })).json() as
    { hash: string; diff: { settings_changed: boolean }; site: Site };
  const publish = async (look?: unknown) => {
    const { hash, site } = await preview(look);
    expect((await post("/api/publish", { title: "Look", preview_hash: hash, ...(look !== undefined && { app_look: look }) })).status).toBe(201);
    return site.payload.presentation.design.app_look;
  };
  const served = async () => (await (await app.request("/api/site")).json() as Site).payload.presentation.design.app_look;
  const mine: Look = { accent: "#2f6b4f", paper: "#f3f2ea", font: "kai" };

  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Look',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, owner);
  });

  // Each case starts from a site never published and no saved design: the suite runs its cases in any order.
  beforeEach(async () => {
    await q("DELETE FROM publish_snapshots WHERE workspace_id = $1", [workspaceId]);
    await setChrome(workspaceId, defaultDesign());
  });

  it("an edition published without a look has none", async () => {
    await publish();
    expect(await served()).toBeUndefined();
  });

  it("the first publish brings the look, and the preview shows it", async () => {
    expect(await publish(mine)).toEqual(mine);
    expect(await served()).toEqual(mine);
    expect((await preview(mine)).diff.settings_changed).toBe(false);
  });

  it("a later publish from another device keeps the site's look", async () => {
    await publish(mine);
    const other = { accent: "#36589a", paper: "#ffffff", font: "sans" };
    expect((await preview(other)).diff.settings_changed).toBe(false);
    expect(await publish(other)).toEqual(mine);
    expect(await served()).toEqual(mine);
  });

  it("a publish that sends none keeps the last one", async () => {
    await publish(mine);
    await publish();
    expect(await served()).toEqual(mine);
  });

  it("the owner's choice in the website settings wins over the site's and the device's", async () => {
    await publish(mine);
    const chosen: Look = { accent: "#36589a", paper: "#ffffff", font: "sans" };
    await setChrome(workspaceId, { ...defaultDesign(), app_look: chosen });
    expect((await preview(mine)).diff.settings_changed).toBe(true);
    expect(await publish(mine)).toEqual(chosen);
    expect(await served()).toEqual(chosen);
  });

  it("publishes the chosen date place; the slides' colours are no part of the site", async () => {
    await publish(mine);
    await setChrome(workspaceId, { ...defaultDesign(), slides_colors: { accent: "#36589a" } });
    expect((await preview(mine)).diff.settings_changed).toBe(false);
    await setChrome(workspaceId, { ...defaultDesign(), slides_colors: { accent: "#36589a" }, list_date: "hidden" });
    await publish(mine);
    const design = (await (await app.request("/api/site")).json() as Site).payload.presentation.design;
    expect(design).toMatchObject({ list_date: "hidden" });
    expect(design).not.toHaveProperty("slides_colors");
  });

  it("a colour that is not a colour never reaches the site", async () => {
    await publish({ accent: "red}</style><script>", paper: "#F3F2EA", font: "papyrus" });
    expect(await served()).toEqual({ accent: "#9c3a48", paper: "#f3f2ea", font: "serif" });
  });
});
