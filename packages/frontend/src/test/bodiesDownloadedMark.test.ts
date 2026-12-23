// The mark "every note body is on this device" (sync_state bodies_downloaded) is what the offline search reads to say its list
// may be incomplete (reads.notes.search: bodiesMayBeMissing). It must not cry wolf: the daily slim refresh of a workspace whose
// bodies are all here keeps it; only a slim bootstrap that leaves MORE notes without text takes it back; a full bootstrap sets it.
import { beforeEach, describe, it, expect, vi } from "vitest";

const disk = vi.hoisted(() => ({ bytes: null as ArrayBuffer | null }));
vi.mock("../lib/indexedDbStorage", () => ({
  idbLoad: async () => disk.bytes,
  idbSave: async (bytes: ArrayBuffer) => { disk.bytes = bytes; },
  idbIsStale: async () => false,
}));
vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});
type Reply = { ok: boolean; result?: unknown; error?: string };
let receive: (event: { data: { id: number; op: string; args: unknown[]; storageScope: string | null } }) => void;
let sequence = 0;
const replies = new Map<number, (reply: Reply) => void>();
async function ok(op: string, ...args: unknown[]) {
  const id = ++sequence;
  const reply = await new Promise<Reply>((resolve) => { replies.set(id, resolve); receive({ data: { id, op, args, storageScope: null } }); });
  expect(reply.ok, reply.error).toBe(true);
  return reply.result;
}

const note = (id: string, markdown: string, bodyLen: number) =>
  ({ id, source_type: "manual", node_type: "content", title: id, slug: id, markdown, body_len: bodyLen, parent_id: "p", hidden: false, order_key: `a${id}`, created_at: "2026-10-01T00:00:00.000Z" });
const bootstrap = (bodies: "none" | "full", notes: ReturnType<typeof note>[]) => ({
  workspace: { id: "w", name: "Test", slug: "test", home_node_id: null }, actor_role: "editor",
  nodes: notes, edges: [], tasks: [], suggestions: [], events: [], pointers: [], bodies,
});
const marked = () => ok("bodiesDownloaded") as Promise<boolean>;

beforeEach(async () => {
  disk.bytes = null;
  vi.resetModules();
  const worker = { onmessage: null, postMessage: (reply: Reply & { id: number }) => { replies.get(reply.id)?.(reply); replies.delete(reply.id); } };
  vi.stubGlobal("self", worker);
  await import("../lib/localDbWorker");
  receive = worker.onmessage!;
  await ok("initLocalDb");
});

describe("the mark that every note body is on this device", () => {
  it("is not set by a slim bootstrap, and the slim refresh of a workspace whose bodies are all here keeps it", async () => {
    await ok("persistBootstrap", bootstrap("none", [note("a", "", 5), note("b", "", 7)]));
    expect(await marked(), "a fresh device has no bodies").toBe(false);
    await ok("storeDownloadedBodies", [{ id: "a", markdown: "hello" }, { id: "b", markdown: "goodbye" }]);
    await ok("markBodiesDownloaded", true);
    // the same notes again (the idle refresh): nothing new lacks its text
    await ok("persistBootstrap", bootstrap("none", [note("a", "", 5), note("b", "", 7)]));
    expect(await marked()).toBe(true);
  });

  it("is taken back by a slim bootstrap that brings a note without its text", async () => {
    await ok("persistBootstrap", bootstrap("none", [note("a", "", 5)]));
    await ok("storeDownloadedBodies", [{ id: "a", markdown: "hello" }]);
    await ok("markBodiesDownloaded", true);
    await ok("persistBootstrap", bootstrap("none", [note("a", "", 5), note("new", "", 9)]));
    expect(await marked()).toBe(false);
  });

  it("is set by a full bootstrap (a small workspace never needs the download pass)", async () => {
    await ok("persistBootstrap", bootstrap("full", [note("a", "hello", 5), note("b", "goodbye", 7)]));
    expect(await marked()).toBe(true);
  });
});
