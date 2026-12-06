// `since` of /api/sync is a non-negative safe integer or a 400 `bad_request`: GET takes decimal digits, POST a number or
// decimal digits. It used to go through parseInt, which read `123abc` as 123 and `1.5` as 1.
import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { q, getWorkspaceId } from "../db.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import syncRouter from "../routes/sync.js";
import type { ActorCtx } from "../types.js";

const admin: ActorCtx = { id: "since-admin", name: "Admin", role: "admin", type: "human" };
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", admin); await next(); });
app.route("/api/sync", syncRouter);

const J = { "content-type": "application/json" };
const get = (since: string) => app.request(`/api/sync?since=${encodeURIComponent(since)}`);
const post = (since: unknown) => app.request("/api/sync", { method: "POST", headers: J, body: JSON.stringify({ since }) });

const BAD_TEXT = [["123abc"], ["1.5"], ["-1"], [""], ["9007199254740992"], ["1e3"], [" 5"], ["0x10"]] as const;

describe.skipIf(!isTestDatabase())("/api/sync since is a strict cursor", () => {
  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    Object.assign(admin, await persistActor(await getWorkspaceId(), admin));
  });

  it.each(BAD_TEXT)("GET since=%j is a 400 bad_request", async (since) => {
    const res = await get(since);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("bad_request");
  });

  it.each(BAD_TEXT)("POST since=%j (text) is a 400 bad_request", async (since) => {
    const res = await post(since);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("bad_request");
  });

  it.each([[1.5], [-1], [9007199254740992], [null], [true], [{}], [[1]]])("POST since=%j (non-cursor value) is a 400", async (since) => {
    expect((await post(since)).status).toBe(400);
  });

  it("normal values are accepted: absent, 0, a number, digits", async () => {
    expect((await app.request("/api/sync")).status).toBe(200);
    expect((await get("0")).status).toBe(200);
    expect((await get("007")).status).toBe(200);
    expect((await post(0)).status).toBe(200);
    expect((await post("12")).status).toBe(200);
    expect((await post(9007199254740991)).status).toBe(200);
    expect((await app.request("/api/sync", { method: "POST" })).status).toBe(200); // no body: from the start
  });
});
