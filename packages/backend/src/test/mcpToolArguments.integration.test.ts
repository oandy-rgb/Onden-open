// What an AI gets back from the MCP endpoint when its arguments are wrong: a field the tool does not take is refused (never
// dropped), and a failure the caller can fix says how. Search text that starts with `-` or holds NUL is answered, never a 500.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { pool } from "../db.js";
import { apiOnError } from "../httpError.js";
import mcpProtocol from "../routes/mcpProtocol.js";
import nodes from "../routes/nodes.js";
import type { ActorCtx } from "../types.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

function serve(actor: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/mcp", mcpProtocol);
  app.route("/nodes", nodes);
  return app;
}

/** The places in a JSON schema, at any depth, where an object with named fields still takes others. */
function openObjects(node: unknown, path: string): string[] {
  if (!node || typeof node !== "object") return [];
  const open = "properties" in node && (node as { additionalProperties?: unknown }).additionalProperties !== false ? [path] : [];
  return [...open, ...Object.entries(node).flatMap(([key, value]) => openObjects(value, `${path}.${key}`))];
}

describe.skipIf(!isTestDb)("MCP tool arguments", () => {
  let app: ReturnType<typeof serve>;
  let owner: ReturnType<typeof serve>;
  let noteId = "";

  beforeAll(async () => {
    registerShippedModules();
    const w = await agentWorld("mcpargs");
    app = serve(w.agent);
    owner = serve(w.owner);
    noteId = await w.note("a-b -c");
  });

  async function rpc(method: string, params: unknown) {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const raw = await res.text();
    const json = raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
    return JSON.parse(json) as { result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string; inputSchema: { additionalProperties?: unknown; properties?: Record<string, { description?: string }> } }> }; error?: { message: string } };
  }
  const call = async (name: string, args: unknown) => {
    const answer = await rpc("tools/call", { name, arguments: args });
    return { isError: answer.result?.isError ?? !!answer.error, text: answer.result?.content?.[0]?.text ?? answer.error?.message ?? "" };
  };

  it("tells a client that no tool takes other fields, and what each field is", async () => {
    const tools = (await rpc("tools/list", {})).result!.tools!;
    expect(tools.length).toBeGreaterThan(5);
    expect(tools.flatMap((t) => openObjects(t.inputSchema, t.name))).toEqual([]);
    expect(tools.flatMap((t) => Object.entries(t.inputSchema.properties ?? {}).filter(([, p]) => !p.description).map(([key]) => `${t.name}.${key}`))).toEqual([]);
  });

  it("refuses a field the tool does not take, naming it and the ones it does", async () => {
    const answer = await call("searchNodes", { query: "a", limt: 3 });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('"limt"');
    expect(answer.text).toContain("query, limit");
  });

  it("refuses a misspelt field inside a list item too", async () => {
    const answer = await call("createNode", { title: "x", attributes: [{ key: "k", value: "v", valueType: "text" }] });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('"valueType"');
  });

  it("says why a note cannot take a view's tag", async () => {
    const { ViewModuleTagError } = await import("../services/viewModules.js");
    const { mcpSafeError } = await import("../services/agentTools/safeError.js");
    expect(mcpSafeError(new ViewModuleTagError("kanban", "board")).message).toContain("add it as a tab");
  });

  it("says which character to remove when the text cannot be stored", async () => {
    for (const [name, args] of [["searchNodes", { query: "a\u0000" }], ["createNode", { title: "a\u0000" }], ["commentOnNote", { id: noteId, text: "a\u0000" }]] as const) {
      const answer = await call(name, args);
      expect(answer.isError, name).toBe(true);
      expect(answer.text, name).toContain("NUL");
      expect(answer.text, name).not.toContain("Something went wrong");
    }
  });

  it("says what is wrong with a tag pack, and that a taken tag name needs another", async () => {
    const bad = await call("proposeTagPack", { name: "a/b" });
    expect(bad.text).toContain("pack.name cannot contain");
    const misspelt = await call("proposeTagPack", { name: "ok", fields: [{ name: "f", requried: true }] });
    expect(misspelt.text).toContain('"requried"');
  });

  it("answers search text that starts with - or holds NUL without a server error", async () => {
    for (const query of ["-", "-a", "-abc", "--", '-"a b"', "-a -b", "-#x", "-k:v", "a -", "-a b"]) {
      expect((await owner.request(`/nodes/search?q=${encodeURIComponent(query)}`)).status, query).toBe(200);
      expect((await call("searchNodes", { query })).isError, query).toBe(false);
    }
    for (const query of ["\0", "a\0", "#a\0", "k:v\0", '"a\0"', "-a\0"]) {
      expect((await owner.request(`/nodes/search?q=${encodeURIComponent(query)}`)).status, JSON.stringify(query)).toBeLessThan(500);
    }
  });
});
