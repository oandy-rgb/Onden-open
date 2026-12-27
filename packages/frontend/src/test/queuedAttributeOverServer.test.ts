// A queued attribute write is laid over what the server answers, as queued title and body are (lib/pendingNoteProjection),
// in the REAL local-copy worker; once it has left the queue the note is read again and the server's value stands.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, ContentNode, NodeAttribute } from "../lib/api";
import type { AppliedSyncDelta } from "../lib/localDb";
import { openWorker, rpc } from "./helpers/localDbWorkerHarness";

const disk = vi.hoisted(() => ({ bytes: null as ArrayBuffer | null }));
vi.mock("../lib/indexedDbStorage", () => ({
  idbIsStale: async () => false,
  idbLoad: async () => disk.bytes,
  idbSave: async (bytes: ArrayBuffer) => { disk.bytes = bytes; },
}));
vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});

const note = (attrs?: Record<string, string>) =>
  ({ id: "n1", source_type: "manual", node_type: "content", title: "n1", slug: "n1", markdown: "", parent_id: null, hidden: false, order_key: "a0", ...(attrs ? { attrs } : {}) }) as ContentNode;
const row = (key: string, value: string) => ({ node_id: "n1", key, value, value_type: "select", is_inheritable: false, source: "ui" });
const boot = (attrs: Record<string, string>) => ({
  workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor", nodes: [note(attrs)],
  edges: [], tasks: [], suggestions: [], events: [], pointers: [], server_id: "s",
  attributes: Object.entries(attrs).map(([key, value]) => row(key, value)),
}) as unknown as Bootstrap;
const delta = (head: number, attributes: { upsert: unknown[]; delete: unknown[] }) => ({
  last_event_id: head, head_event_id: String(head), server_id: "s", nodes: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] },
  edges: { upsert: [], delete: [] }, attributes, workspace: null,
});
const queue = async (method: "PUT" | "DELETE", key: string, value?: string): Promise<number> => {
  await rpc("addPendingWrite", method, `/api/nodes/n1/attributes/${key}`, value === undefined ? null : JSON.stringify({ value }), `${method}-${key}-${value}`);
  return (await rpc<Array<{ id: number }>>("getPendingWrites")).at(-1)!.id;
};
const shown = async () => (await rpc<Bootstrap>("loadBootstrap")).nodes[0]!.attrs;
const kept = async (key: string) => (await rpc<NodeAttribute | null>("getNodeAttributeRecord", "n1", key));

beforeEach(async () => {
  disk.bytes = null;
  await openWorker();
  await rpc("persistBootstrap", boot({ status: "a", old: "x" }));
});

describe("a queued attribute write over a server answer", () => {
  it("a delta keeps the queued value and the queued removal", async () => {
    await queue("PUT", "status", "b");
    await queue("DELETE", "old");
    const applied = await rpc<AppliedSyncDelta>("applySync", delta(10, { upsert: [row("status", "a"), row("old", "x")], delete: [] }));
    expect(applied.attributes.upsert).toEqual([row("status", "b")]);
    expect(applied.attributes.delete).toEqual([{ node_id: "n1", key: "old" }]);
    expect(await shown()).toEqual({ status: "b" });
    expect(applied.heldText).toEqual(["n1"]);
  });

  it("a delta does not remove a value still queued", async () => {
    await rpc("upsertAttribute", "n1", "status", "b", "select");
    await queue("PUT", "status", "b");
    const applied = await rpc<AppliedSyncDelta>("applySync", delta(10, { upsert: [], delete: [{ node_id: "n1", key: "status" }] }));
    expect(applied.attributes.delete).toEqual([]);
    expect(await shown()).toMatchObject({ status: "b" });
  });

  it("a bootstrap keeps the queued values, one the server never had included", async () => {
    await queue("PUT", "status", "b");
    await queue("PUT", "added", "new");
    await queue("DELETE", "old");
    const answer = await rpc<Bootstrap>("persistBootstrap", boot({ status: "a", old: "x" }));
    expect(answer.nodes[0]!.attrs).toEqual({ status: "b", added: "new" });
    expect(await shown()).toEqual({ status: "b", added: "new" });
    expect((await kept("status"))?.value_type).toBe("select");
  });

  it("once sent, the note is read again and the server's value stands in the copy", async () => {
    const id = await queue("PUT", "status", "b");
    await rpc("applySync", delta(10, { upsert: [row("status", "c")], delete: [] }));
    expect(await rpc("heldNotesNowSent")).toEqual([]);
    await rpc("clearPendingWrite", id);
    expect(await rpc("heldNotesNowSent")).toEqual(["n1"]);
    await rpc("persistRemoteNode", note({ status: "c", old: "x" }), "11", "s");
    expect(await shown()).toEqual({ status: "c", old: "x" });
    expect((await kept("status"))?.value_type).toBe("select");
    expect(await rpc("heldNotesNowSent")).toEqual([]);
  });

  it.each(["page_stickers", "ink_data"])("%s stays out of the list, and the server's copy of it is kept while one is queued", async (key) => {
    await queue("PUT", key, "mine");
    await rpc("applySync", delta(10, { upsert: [row(key, "theirs")], delete: [] }));
    expect((await kept(key))?.value).toBe("theirs");
    expect(await shown()).toEqual({ status: "a", old: "x" });
  });

  it("a field whose name holds a slash is its own field", async () => {
    await queue("PUT", encodeURIComponent("status/unit"), "10");
    const applied = await rpc<AppliedSyncDelta>("applySync", delta(10, { upsert: [row("status", "a"), row("status/unit", "9")], delete: [] }));
    expect(applied.attributes.upsert).toEqual([row("status", "a"), row("status/unit", "10")]);
    expect(await shown()).toEqual({ status: "a", old: "x", "status/unit": "10" });
    const answer = await rpc<Bootstrap>("persistBootstrap", { ...boot({ status: "a", "status/unit": "9" }), last_event_id: "11" });
    expect(answer.nodes[0]!.attrs).toEqual({ status: "a", "status/unit": "10" });
  });

  // Two layers saved together are one request with no field in its path (pageLayerWriter.savePageLayers): each is a queued value like any other.
  const queuePair = async (images: string, stickers: string) => {
    await rpc("upsertAttribute", "n1", "page_images", images);
    await rpc("addPendingWrite", "PUT", "/api/nodes/n1/attributes", JSON.stringify({ attributes: {
      page_images: { value: images, value_type: "text", base_value: "" }, page_stickers: { value: stickers, value_type: "text", base_value: "" },
    } }), `pair-${images}`);
  };

  it("a paired save stands over an earlier single one of the same field, and its unlisted half stays out of the list", async () => {
    await queue("PUT", "page_images", "v1");
    await queuePair("v2", "s2");
    const applied = await rpc<AppliedSyncDelta>("applySync", delta(10, { upsert: [row("page_images", "theirs"), row("page_stickers", "theirs")], delete: [] }));
    expect(applied.attributes.upsert).toEqual([row("page_images", "v2"), row("page_stickers", "theirs")]);
    expect((await kept("page_images"))?.value).toBe("v2");
    expect(await shown()).toEqual({ status: "a", old: "x", page_images: "v2" });
  });

  it("a note read again while another field's device value is held keeps the paired save", async () => {
    await queuePair("v2", "s2");
    await queue("PUT", "status", "b");
    await rpc("applySync", delta(10, { upsert: [row("status", "c")], delete: [] }));
    await rpc("persistRemoteNode", note({ status: "c", old: "x", page_images: "v0" }), "11", "s");
    expect((await kept("page_images"))?.value).toBe("v2");
    expect(await shown()).toEqual({ status: "b", old: "x", page_images: "v2" });
  });
});
