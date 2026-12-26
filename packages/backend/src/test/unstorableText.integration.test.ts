// A value the database can never hold (a NUL character, half of an emoji) is refused with 400 `unstorable_text`, so an offline queue sets
// that one write aside instead of sending it for ever (issue #3258). Any other database failure stays a 500.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const app = new Hono();
app.onError(apiOnError);
// A write whose route lets such a character through to the database, as `pdf_text` did: in a text parameter and in JSON.
app.post("/text", async (c) => c.json((await q("SELECT $1::text AS v", ["a\u0000b"])).rows));
app.post("/json", async (c) => c.json((await q("SELECT $1::jsonb ->> 'v' AS v", [JSON.stringify({ v: "a\u0000b" })])).rows));
// Half of an emoji (a cut between the two leaves it) inside JSON, as an event's payload holds a written text.
app.post("/half/:code", async (c) => c.json((await q("SELECT $1::jsonb ->> 'v' AS v", [JSON.stringify({ v: `a${String.fromCharCode(parseInt(c.req.param("code"), 16))}` })])).rows));
app.post("/bad-json", async (c) => c.json((await q("SELECT $1::jsonb AS v", ["{"])).rows));
app.post("/code/:code", (c) => { throw Object.assign(new Error("broken"), { code: c.req.param("code") }); });
app.post("/broken", () => { throw Object.assign(new Error("broken"), { code: "XX000" }); });

describe.skipIf(!isTestDb)("text the database cannot hold (DB)", () => {
  it.each(["/text", "/json", "/half/d83d", "/half/de00"])("%s is refused with 400 unstorable_text", async (path) => {
    const res = await app.request(path, { method: "POST" });
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 400, body: { error: "unstorable_text" } });
  });

  // `/bad-json` is 22P02 in the database like a half character, and only the half character is the sent data's fault.
  it.each(["/broken", "/bad-json"])("%s stays a 500", async (path) => {
    expect((await app.request(path, { method: "POST" })).status).toBe(500);
  });
});

// The mapping alone, without a database.
describe("how the boundary answers a database error", () => {
  it("an unstorable text is a 400, not a 500 that is sent again for ever", async () => {
    for (const code of ["22P05", "22021"]) expect((await app.request(`/code/${code}`, { method: "POST" })).status, code).toBe(400);
  });

  it.each(["XX000", "22P02", "23514", "40001", "54000"])("%s stays a 500", async (code) => {
    expect((await app.request(`/code/${code}`, { method: "POST" })).status).toBe(500);
  });
});
