// One rule for how short a search may be: any text of one grapheme or more is answered (TextSearchEngine.build contract,
// services/textSearch.ts), by the HTTP route and by the AI tool `searchNodes` alike. Before this, the route answered `[]`
// for a raw query shorter than 2 UTF-16 units, so a Han character of Extension B (2 units) was asked and a BMP one was not.
//
// Needs a database whose name ends in _test. Nothing here skips on PGlite: the cancellation tests assert what each driver does
// (db.qUntilAborted; with the pool full: qUntilAbortedPool.integration.test.ts). The pgroonga engine's half of this rule is in properties/searchPrefix.metamorphic.integration.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { qUntilAborted, q } from "../db.js";
import { needsPostgresServer } from "./helpers/pgliteSkips.js";
import { Hono } from "hono";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { SEARCH_SYNTAX_PREFIXES } from "./helpers/searchSyntaxPrefixes.js";
import { freshWorkspace } from "./helpers/roundTripWorld.js";
import { createNote } from "../services/noteCreate.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import * as textSearch from "../services/textSearch.js";
import { resetTextSearchEngineChoice } from "../services/textSearch.js";
import { searchNodes as searchTool } from "../services/agentTools/searchNodes.js";
import { apiOnError } from "../httpError.js";
import type { ActorCtx } from "../types.js";

let WS = "";
vi.mock("../db", async (original) => ({ ...await original<Record<string, unknown>>(), getWorkspaceId: async () => WS }));

const enabled = isTestDatabase();
// Only a Postgres server has a second connection to cancel a statement from; PGlite runs it to the end.
const cancelsOnServer = !needsPostgresServer;

async function world(notes: Array<{ title: string; body: string }>) {
  process.env.ONDEN_SEARCH_ENGINE = "portable";
  resetTextSearchEngineChoice();
  const { ws, actor } = await freshWorkspace("one-grapheme");
  WS = ws;
  const ids: string[] = [];
  for (const note of notes) ids.push((await createNote({ actor, workspaceId: ws, title: note.title, markdown: note.body, event: { uiContext: "test.oneGrapheme" } })).node.id);
  await awaitAllDispatchers();
  const router = (await import("../routes/nodes.js")).default;
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/nodes", router);
  const route = async (query: string): Promise<number[]> => {
    const res = await app.request(`/api/nodes/search?q=${encodeURIComponent(query)}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as Array<{ id: string }>).map((row) => ids.indexOf(row.id)).sort((a, b) => a - b);
  };
  const tool = async (query: string): Promise<number[]> =>
    (await searchTool.handler({ query, limit: 20 }, { workspaceId: ws, actor } as never)).map((row) => ids.indexOf(row.id)).sort((a, b) => a - b);
  const status = async (query: string): Promise<number> => (await app.request(`/api/nodes/search?q=${encodeURIComponent(query)}`)).status;
  /** The route, as a client that can hang up: `signal` is the request's own (Hono hands it to the handler as c.req.raw.signal). */
  const routeWithSignal = (query: string, signal: AbortSignal) => app.request(`/api/nodes/search?q=${encodeURIComponent(query)}`, { signal });
  /** How many rows the route answers with, with `extra` added to its query string. */
  const count = async (query: string, extra = ""): Promise<number> =>
    ((await (await app.request(`/api/nodes/search?q=${encodeURIComponent(query)}${extra}`)).json()) as unknown[]).length;
  return { route, tool, status, routeWithSignal, count };
}

afterEach(() => { delete process.env.ONDEN_SEARCH_ENGINE; resetTextSearchEngineChoice(); });

describe.skipIf(!enabled)("a one-grapheme query is answered, by the route and by the AI tool alike", () => {
  const notes = [
    { title: "筆", body: "" }, { title: "記", body: "ㄅㄅㄅ 筆" }, { title: "ext", body: "\u{20000}\u{20000}" },
    { title: "letters", body: "a q b" }, { title: "digits", body: "x 7 y" }, { title: "party", body: "🎉 😀 🎉" },
  ];
  // [query, indexes of the notes it must find]
  const CASES: Array<[string, number[]]> = [["筆", [0, 1]], ["ㄅ", [1]], ["\u{20000}", [2]], ["q", [3]], ["7", [4]], ["😀", [5]]];

  it.each(CASES)("portable engine: %j finds notes %j through the route and the AI tool", async (query, expected) => {
    const w = await world(notes);
    expect(await w.route(query)).toEqual(expected);
    expect(await w.tool(query)).toEqual(expected);
  });

  it("answers the first 30 matches, and every one of them with all=1", async () => {
    const w = await world(Array.from({ length: 33 }, (_, i) => ({ title: `many ${i}`, body: "" })));
    expect(await w.count("many")).toBe(30);
    expect(await w.count("many", "&all=1")).toBe(33);
  });

  it("a query that is only whitespace is still empty", async () => {
    const w = await world(notes);
    expect(await w.route("   ")).toEqual([]);
  });

  it("portable engine: every query-syntax prefix answers 200", async () => {
    const w = await world(notes);
    for (const query of SEARCH_SYNTAX_PREFIXES) expect(await w.status(query), JSON.stringify(query)).toBe(200);
  });

  it("a signal that has already aborted stops the statement before it starts, on either driver", async () => {
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(qUntilAborted("SELECT 1", undefined, controller.signal)).rejects.toThrow("gone");
  });

  it("a text stored decomposed is found by the precomposed spelling and the other way round (portable)", async () => {
    const w = await world([{ title: "d", body: "e\u0301" }, { title: "p", body: "\u00E9" }]);
    expect(await w.route("\u00E9")).toEqual([0, 1]);
    expect(await w.route("e\u0301")).toEqual([0, 1]);
  });

  // The whole path: a client hangs up on /api/nodes/search while the database is still scanning. The real route, the real service
  // and the real cancellable query run; only the engine's condition is slow.
  it("a client that hangs up on the search route cancels the running statement (Postgres server)", async () => {
    const w = await world([{ title: "筆", body: "" }]); // one note: the slow condition sleeps once per row
    const seconds = cancelsOnServer ? 20 : 1;
    vi.spyOn(textSearch, "textSearchEngine").mockResolvedValue({ name: "portable", build: () => ({ match: `(pg_sleep(${seconds}) IS NOT NULL)`, order: "0::int", keywords: "ARRAY[]::text[]", pdfText: "NULL::text" }) });
    const controller = new AbortController();
    const started = Date.now();
    const pending = Promise.resolve(w.routeWithSignal("筆", controller.signal)).then((res) => res.status, () => "hung up");
    if (!cancelsOnServer) {
      setTimeout(() => controller.abort(), 200);
      expect(await pending, "PGlite: the statement runs to the end and the request is not an error").toBe(200);
      vi.restoreAllMocks();
      return;
    }
    const running = async (): Promise<number> => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE query LIKE '%pg_sleep(20)%' AND state = 'active' AND pid <> pg_backend_pid() AND datname = current_database()`)).rows[0]!.n;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await running(), "the statement is running while the client waits").toBeGreaterThan(0);
    controller.abort();
    await pending;
    // the cancel arrives a moment after the hang-up
    let left = 1;
    for (let attempt = 0; attempt < 20 && left > 0; attempt++) {
      left = await running();
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(left, "no statement is left running on the server").toBe(0);
    expect(Date.now() - started, "long before the statement's own 20 s").toBeLessThan(8000);
    vi.restoreAllMocks();
  });
});
