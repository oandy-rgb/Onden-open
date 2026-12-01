import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { parseUnambiguousJson, AmbiguousJsonError } from "../services/requestJson.js";
import { parseBody, readJsonBody } from "../routes/params.js";
import mcpProtocol from "../routes/mcpProtocol.js";
import { z } from "zod";

const hasAmbiguousKeys = (text: string) => { try { parseUnambiguousJson(text); return false; } catch (e) { if (e instanceof AmbiguousJsonError) return true; throw e; } };

describe("parseUnambiguousJson", () => {
  it.each([
    ["the same key twice at the top", `{"role":"viewer","role":"owner"}`],
    ["the same key twice, nested", `{"a":{"b":1,"b":2}}`],
    ["the same key twice in an array element", `{"a":[{"x":1},{"y":1,"y":2}]}`],
    ["a pair that differs only in case", `{"Role":"viewer","role":"owner"}`],
    ["a pair that is the same through an escape", `{"role":1,"\\u0072ole":2}`],
    ["keys with whitespace before the colon", `{"k" :1, "K"\n:2}`],
    ["a top-level array of such objects", `[{"a":1,"A":1}]`],
  ])("refuses %s", (_n, text) => {
    expect(hasAmbiguousKeys(text)).toBe(true);
    expect(() => parseUnambiguousJson(text)).toThrow(AmbiguousJsonError);
  });

  it.each([
    ["the same key in two different objects", `{"a":{"id":1},"b":{"id":2},"c":[{"id":3},{"id":4}]}`],
    ["a string value equal to a key", `{"a":"a","b":"a"}`],
    ["a value that looks like a key", `{"a":"b\\":1,\\"b","b":2}`],
    ["a key reused after its object closed", `{"a":{"x":1},"x":2}`],
    ["scalars and empties", `[1,"a",null,{},[]]`],
    ["a string with an escaped quote", `{"a\\"":1,"a":2}`],
  ])("passes %s", (_n, text) => {
    expect(hasAmbiguousKeys(text)).toBe(false);
    expect(parseUnambiguousJson(text)).toEqual(JSON.parse(text));
  });

  it("keeps malformed JSON a SyntaxError, and deep nesting working", () => {
    expect(() => parseUnambiguousJson(`{"a":`)).toThrow(SyntaxError);
    const deep = "[".repeat(5000) + "]".repeat(5000);
    expect(hasAmbiguousKeys(deep)).toBe(false);
    const deepObj = '{"a":'.repeat(2000) + "1" + "}".repeat(2000);
    expect(hasAmbiguousKeys(deepObj)).toBe(false);
  });
});

describe("the body reader answers an ambiguous body with a fixed 400", () => {
  const app = new Hono<{ Variables: { actor: unknown } }>();
  app.onError(apiOnError);
  app.post("/raw", async (c) => c.json(await readJsonBody(c)));
  app.post("/shape", async (c) => c.json(await parseBody(c, z.object({ role: z.string() }))));
  app.use("/mcp/*", async (c, next) => { c.set("actor", { id: "a" }); await next(); });
  app.route("/mcp", mcpProtocol as never);
  const post = (path: string, body: string) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body });

  it("400 ambiguous_json without echoing the key", async () => {
    const res = await post("/raw", `{"secretKey":1,"SECRETKEY":2}`);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "ambiguous_json", detail: "the request body names the same field twice" });
    expect(text).not.toMatch(/secretkey/i);
  });

  it("goes through the schema reader too, and a normal body passes", async () => {
    expect((await post("/shape", `{"role":"a","role":"b"}`)).status).toBe(400);
    expect(await (await post("/shape", `{"role":"a"}`)).json()).toEqual({ role: "a" });
  });

  it("an MCP JSON-RPC request gets a JSON-RPC error with the same message", async () => {
    for (const body of [`{"jsonrpc":"2.0","id":1,"method":"tools/list","method":"x"}`, `[{"jsonrpc":"2.0","id":1,"Id":2,"method":"ping"}]`]) {
      const res = await post("/mcp", body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "the request body names the same field twice" } });
    }
  });
});
