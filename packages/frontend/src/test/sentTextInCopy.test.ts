// The local copy takes the text of a note save the server accepted (lib/data/writeRecovery.ts settleAcceptedSave): a
// queued save has no other writer of the copy, so a reload before the next sync showed the text from before it. The real
// worker over a real sql.js database.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openWorker, reopen, rpc } from "./helpers/localDbWorkerHarness";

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
// What writeRecovery asks of the copy goes to the real worker below.
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  keepSentText: (...args: unknown[]) => rpc("keepSentText", ...args),
  readNoteAgain: (...args: unknown[]) => rpc("readNoteAgain", ...args),
}));

const note = { id: "n1", source_type: "manual", node_type: "content", title: "Before", slug: "n1", markdown: "old", parent_id: null, hidden: false };
const stored = async () => ({
  body: await rpc<string | null>("getStoredBody", "n1"),
  title: (await rpc<{ nodes: Array<{ id: string; title: string }> } | null>("loadBootstrap"))?.nodes.find((n) => n.id === "n1")?.title,
});

describe("keepSentText", () => {
  beforeEach(async () => {
    disk.bytes = null;
    await openWorker();
    await rpc("persistBootstrap", {
      bodies: "all", last_event_id: "1", workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor",
      nodes: [note], edges: [], tasks: [], suggestions: [], events: [],
    });
  });

  it("puts the sent body on the stored row, which a reload reads; a title not sent stays", async () => {
    await rpc("keepSentText", "n1", { markdown: "old\nsent" });
    await reopen();
    expect(await stored()).toEqual({ body: "old\nsent", title: "Before" });
  });

  it("a sent title alone leaves the body", async () => {
    await rpc("keepSentText", "n1", { title: "After" });
    expect(await stored()).toEqual({ body: "old", title: "After" });
  });

  // The queue row's removal is journalled at once: what the save left in the copy has to be on disk with it, or a page
  // killed before the next whole-copy save has neither the row nor the text.
  it("is on disk before the queue row's removal, for a page killed with no save of the whole copy", async () => {
    await rpc("flushLocalDbSync");
    await rpc("addPendingWrite", "PATCH", "/api/nodes/n1", JSON.stringify({ markdown: "old\nsent" }), "k1");
    await rpc("keepSentText", "n1", { markdown: "old\nsent" });
    await rpc("readNoteAgain", "n1");
    const [row] = await rpc<Array<{ id: number }>>("getPendingWrites");
    await rpc("clearPendingWrite", row!.id, "k1");
    await openWorker();
    expect(await rpc("getPendingWrites")).toEqual([]);
    expect(await rpc("getStoredBody", "n1")).toBe("old\nsent");
    expect(await rpc("heldNotesNowSent")).toEqual(["n1"]);
  });

  it("makes no row for a note the copy does not hold", async () => {
    await rpc("keepSentText", "gone", { title: "x", markdown: "y" });
    expect(await rpc("getStoredBody", "gone")).toBeNull();
  });
});

// The server takes a save of this device and answers it; settleAcceptedSave puts what that says in the copy. A replay
// of a key the server committed before is answered `{ deduped: true }` alone (backend app.ts): the save in recovery
// whose answer was lost, retried after a sync already brought that text and a line another device added after it.
describe("a note save the server took, in the local copy", () => {
  const save = { method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify({ markdown: "one\nmine", base_markdown: "one" }), idemKey: "k1" };
  beforeEach(async () => {
    disk.bytes = null;
    await openWorker();
    await rpc("persistBootstrap", {
      bodies: "all", last_event_id: "3", workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor",
      nodes: [{ ...note, markdown: "one\nmine\nother device" }], edges: [], tasks: [], suggestions: [], events: [],
    });
  });
  const settle = async (answer: unknown) => {
    const { settleAcceptedSave } = await import("../lib/data/writeRecovery");
    await settleAcceptedSave(save, answer);
    await reopen();
  };

  it("a replay's answer leaves the newer text a sync brought, and the note is read again", async () => {
    await settle({ deduped: true });
    expect((await stored()).body).toBe("one\nmine\nother device");
    expect(await rpc("heldNotesNowSent")).toEqual(["n1"]);
  });

  it("a save taken now puts the sent text there, and nothing is read again", async () => {
    await settle({ ...note, markdown: "one\nmine" });
    expect((await stored()).body).toBe("one\nmine");
    expect(await rpc("heldNotesNowSent")).toEqual([]);
  });
});

// The answer is the row as the server took the save. A sync that brought a newer row first already put the field this
// save did not send in the copy, past the answer's: the answer's value for that field is older and is not written.
describe("a save's answer that arrives after a sync", () => {
  beforeEach(async () => {
    disk.bytes = null;
    await openWorker();
    await rpc("persistBootstrap", {
      bodies: "all", last_event_id: "6", workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor",
      nodes: [{ ...note, title: "New title", markdown: "one\nmine\nother device" }], edges: [], tasks: [], suggestions: [], events: [],
    });
  });
  const settle = async (sent: Record<string, string>, answer: unknown) => {
    const { settleAcceptedSave } = await import("../lib/data/writeRecovery");
    await settleAcceptedSave({ method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify(sent), idemKey: "k2" }, answer);
    await reopen();
  };

  it("a body save leaves the title another device set", async () => {
    await settle({ markdown: "one\nmine\nother device\nmore" }, { ...note, title: "Old title", markdown: "one\nmine\nother device\nmore" });
    expect(await stored()).toEqual({ body: "one\nmine\nother device\nmore", title: "New title" });
  });

  it("a title save leaves the line another device added", async () => {
    await settle({ title: "Mine" }, { ...note, title: "Mine", markdown: "one\nmine" });
    expect(await stored()).toEqual({ body: "one\nmine\nother device", title: "Mine" });
  });
});
