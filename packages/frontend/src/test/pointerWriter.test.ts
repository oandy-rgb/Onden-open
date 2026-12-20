// Shortcuts (pins) go through one writer: an existing pin counts as success and
// is not reported, a refusal is reported once and rethrown, an unpin rides the
// offline queue, and 「改成主要」 is the move plus the two shortcut writes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const submitWrite = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: (...args: unknown[]) => submitWrite(...args),
}));

// The device copy is not what these tests are about (a note write updates it after the server accepts).
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: vi.fn(async () => {}), removeNode: vi.fn(async () => {}),
}));

import { makePointerPrimary, pinPointer, unpinPointer } from "../lib/data/pointerWriter";
import { ApiError } from "../lib/api";
import { getAppState, getNode, resetAppState, setData } from "../lib/appStore";
import type { ContentNode, NotePointer } from "@onden/contract";

const errors = () => getAppState().toasts.filter((toast) => toast.kind === "error");
function respond(status: number, body: unknown = {}) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

beforeEach(() => { resetAppState(); submitWrite.mockReset().mockResolvedValue({ status: "accepted", where: "server", value: undefined }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("pointer writer", () => {
  it("creates a pin", async () => {
    respond(201, { id: "p1" });
    await expect(pinPointer("t1", "parent-1")).resolves.toBe("created");
    expect(errors()).toHaveLength(0);
  });

  it("treats an existing pin (409) as the requested state, without an error", async () => {
    respond(409, { error: "pointer already exists at this location" });
    await expect(pinPointer("t1", "parent-1")).resolves.toBe("exists");
    expect(errors()).toHaveLength(0);
  });

  it("reports a pin under a tag (409 parent_kind_mismatch) as a refusal, not an existing pin (D101)", async () => {
    respond(409, { error: "parent_kind_mismatch" });
    await expect(pinPointer("t1", "tag-1")).rejects.toBeInstanceOf(ApiError);
    expect(errors()).toHaveLength(1);
  });

  it("reports a refused pin once and rethrows", async () => {
    respond(403, { error: "forbidden" });
    await expect(pinPointer("t1", "parent-1")).rejects.toBeInstanceOf(ApiError);
    expect(errors()).toHaveLength(1);
  });

  it("unpins through the offline queue and reports a refusal", async () => {
    await unpinPointer("p1");
    expect(submitWrite.mock.calls[0]![0]).toMatchObject({ method: "DELETE", path: "/api/pointers/p1", body: null });
    submitWrite.mockRejectedValueOnce(new ApiError(403, JSON.stringify({ error: "forbidden" })));
    await expect(unpinPointer("p2")).rejects.toBeInstanceOf(ApiError);
    expect(errors()).toHaveLength(1);
  });
});

const note = (id: string, parent_id: string | null): ContentNode => ({ id, title: id, parent_id, node_type: "content", space_id: "s1", markdown: "", order_key: "a0" } as ContentNode);
const pointer = (id: string, parent_id: string, target_id: string, order_key = "a0"): NotePointer => ({ id, parent_id, target_id, order_key, display_prefix: null });
function seed(nodes: ContentNode[], pointers: NotePointer[]) {
  setData((data) => ({ ...data, nodes, pointers }));
}

describe("a new shortcut", () => {
  it("is shown at once, after the server accepted it, last among its parent's shortcuts with the key it sent", async () => {
    seed([note("t1", null), note("folder", null)], [pointer("p0", "folder", "other", "a5")]);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "p1" }), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    await pinPointer("t1", "folder");
    const sent = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { order_key: string };
    expect(sent.order_key > "a5").toBe(true);
    expect(getAppState().data.pointers).toContainEqual(expect.objectContaining({ id: "p1", parent_id: "folder", target_id: "t1", order_key: sent.order_key }));
  });
});

describe("改成主要 (makePointerPrimary)", () => {
  it("moves the note to the shortcut's parent, keeps the old home as a shortcut and drops the one it moved to", async () => {
    seed([note("n", "home"), note("home", null), note("there", null)], [pointer("p1", "there", "n")]);
    respond(201, { id: "p2" });
    await expect(makePointerPrimary("p1")).resolves.toBe("done");
    expect(getNode("n")?.parent_id).toBe("there");
    expect(submitWrite.mock.calls.map(([w]) => `${(w as { method: string }).method} ${(w as { path: string }).path}`)).toEqual(["PATCH /api/nodes/n", "DELETE /api/pointers/p1"]);
    const pointers = getAppState().data.pointers ?? [];
    expect(pointers).toContainEqual(expect.objectContaining({ id: "p2", parent_id: "home", target_id: "n" }));
    expect(pointers.map((p) => p.id)).not.toContain("p1");
    expect(errors().map((e) => e.message)).toEqual([]);
  });

  it("leaves no shortcut at the top level when the note had no parent", async () => {
    seed([note("n", null), note("there", null)], [pointer("p1", "there", "n")]);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(makePointerPrimary("p1")).resolves.toBe("done");
    expect(fetch).not.toHaveBeenCalled();
    expect(getNode("n")?.parent_id).toBe("there");
  });

  it("changes nothing when the move is refused: no shortcut written, the shortcut stays, the note stays home", async () => {
    seed([note("n", "home"), note("home", null), note("there", null)], [pointer("p1", "there", "n")]);
    submitWrite.mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: "parent_in_other_space" })));
    // A refused write is put right from the server's copy: still at home.
    const fetch = vi.fn(async () => new Response(JSON.stringify(note("n", "home")), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await expect(makePointerPrimary("p1")).resolves.toBe("refused");
    // No shortcut was written (the note writer may read the note back to put it right).
    expect(fetch.mock.calls.filter((call) => String((call as unknown[])[0]).includes("/api/pointers"))).toEqual([]);
    expect(getNode("n")?.parent_id).toBe("home");
    expect(getAppState().data.pointers?.map((p) => p.id)).toEqual(["p1"]);
    expect(errors()).toHaveLength(1);
  });
});
