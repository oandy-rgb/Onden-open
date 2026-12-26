import { Hono } from "hono";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { parseQuery, uuidQuery } from "../routes/params.js";

const A = "11111111-1111-4111-8111-111111111111";
const app = new Hono()
  .get("/one", (c) => c.json(parseQuery(c, z.object({ q: z.string(), note: z.array(z.string()).optional() }), { repeated: ["note"] })))
  .get("/id", (c) => c.text(uuidQuery(c, "space")));
const get = async (path: string) => (await app.request(path)).text();

describe("a query name sent twice", () => {
  it("is the first value only, never an array or a joined string", async () => {
    expect(await get("/one?q=a&q=b")).toBe('{"q":"a"}');
    expect(await get("/one?q=a&%71=b")).toBe('{"q":"a"}');
  });

  it("is every value only for a name the route lists as repeated", async () => {
    expect(await get("/one?q=a&note=1&note=2")).toBe('{"q":"a","note":["1","2"]}');
  });

  it("the value that was checked is the value used", async () => {
    expect(await get(`/id?space=${A}&space=nonsense`)).toBe(A);
  });
});
