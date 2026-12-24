// 「拆成幾則」's writer (lib/data/noteSplitWriter.ts): the split is one write. Online it is answered at once; offline
// it waits in this device's queue and goes out when the connection is back, under the same idempotency key; a
// refusal with blockers is told to the dialog, not shown as a failure. Fake server (the api seam), fake local copy.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ api: vi.fn(), queue: [] as Array<Record<string, unknown>>, rowId: 0 }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("../lib/localDb", () => ({
  upsertNode: vi.fn(), removeNode: vi.fn(async () => {}), upsertAttribute: vi.fn(), persistRemoteNode: vi.fn(async (row: unknown) => row),
  catchUpWithOtherTabs: vi.fn(async () => {}),
  holdPlaceRead: vi.fn(async () => {}), getPlaceReads: vi.fn(async () => []), donePlaceRead: vi.fn(async () => {}),
  addPendingWrite: vi.fn(async (method: string, path: string, body: string | null, idem_key: string) => {
    mocks.queue.push({ id: ++mocks.rowId, method, path, body, idem_key, attempts: 0, targets: writeTargets({ method, path, body }) });
  }),
  getPendingWrites: vi.fn(async () => [...mocks.queue]),
  clearPendingWrite: vi.fn(async (id: number) => { mocks.queue = mocks.queue.filter((w) => w.id !== id); }),
  bumpPendingWriteAttempt: vi.fn(async () => 1),
  storeRejectedWrite: vi.fn(async (request, rejection) => ({ ...request, id: 301, attempts: 0, rejection })),
  rejectPendingWrite: vi.fn(async (write: Record<string, unknown>, rejection: string) => {
    mocks.queue = mocks.queue.filter((w) => w.id !== write.id);
    return { ...write, rejection };
  }),
}));

import { createHash } from "node:crypto";
import { ApiError, type ContentNode } from "../lib/api";
import { writeTargets } from "../lib/pendingWriteTargets";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { makeNoteSplitWriter } from "../lib/data/noteSplitWriter";
import { flushPendingWrites, submitWrite } from "../lib/data/writeQueue";
import { getRecoveryWrites } from "../lib/data/writeRecovery";
import type { DataCtx } from "../lib/data/types";
import { setLocalePref } from "../lib/i18n";
import { ownerData } from "./ownerData";

const BODY = "# A\na\n# B\nb\n";
const big: ContentNode = { id: "n1", title: "書籤", markdown: BODY, slug: "n1", source_type: "manual", node_type: "content", parent_id: null };
const choice = { by: { kind: "heading", level: 1 } as const, keep: "toc" as const };
const answer = { note: { markdown: "- [[A]]\n- [[B]]\n" }, child_ids: ["c1", "c2"], event_id: "41" };

function harness(online: boolean) {
  const addToast = vi.fn();
  const refresh = vi.fn(async () => {});
  const ctx: DataCtx = { get data() { return getAppState().data; }, online, setData, addToast, scheduleUserFolderSync: vi.fn(), refresh };
  return { writer: makeNoteSplitWriter(ctx), addToast, refresh };
}
const splitCalls = () => mocks.api.mock.calls.filter(([path, init]) => String(path).endsWith("/split") && (init as RequestInit)?.method === "POST");

beforeEach(() => {
  mocks.api.mockReset();
  mocks.queue = [];
  mocks.rowId = 0;
  setLocalePref("en");
  resetAppState({ data: { ...ownerData, nodes: [big] } });
});

describe("noteSplitWriter", () => {
  it("online: one POST with the text's hash; the note reads as the server saved it", async () => {
    mocks.api.mockResolvedValue(answer);
    const { writer, refresh } = harness(true);
    const outcome = await writer.split("n1", BODY, choice);
    expect(outcome).toEqual({ kind: "done", childIds: ["c1", "c2"], eventId: "41", noteMarkdown: answer.note.markdown });
    const [[path, init]] = splitCalls();
    expect(path).toBe("/api/nodes/n1/split");
    const sent = JSON.parse(String((init as RequestInit).body));
    expect(sent).toMatchObject({ by: choice.by, keep: "toc", numbered_title: "Part {n}" });
    expect(sent.body_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.dry_run).toBeUndefined();
    expect(new Headers((init as RequestInit).headers).get("Idempotency-Key")).toBeTruthy();
    expect(getAppState().data.nodes[0]!.markdown).toBe(answer.note.markdown);
    expect(refresh).toHaveBeenCalled();
  });

  it("offline: the split waits in the queue, nothing changes on screen, and it is sent once the connection is back", async () => {
    const { writer } = harness(false);
    const outcome = await writer.split("n1", BODY, choice);
    expect(outcome).toEqual({ kind: "queued" });
    expect(splitCalls()).toHaveLength(0);
    expect(mocks.queue).toHaveLength(1);
    expect(mocks.queue[0]).toMatchObject({ method: "POST", path: "/api/nodes/n1/split" });
    expect(getAppState().data.nodes[0]!.markdown).toBe(BODY); // not split until the server says so

    const key = mocks.queue[0]!.idem_key;
    mocks.api.mockResolvedValue(answer);
    await flushPendingWrites();
    expect(splitCalls()).toHaveLength(1);
    expect(new Headers((splitCalls()[0]![1] as RequestInit).headers).get("Idempotency-Key")).toBe(key);
    expect(mocks.queue).toHaveLength(0);
  });

  it("a refusal with blockers goes to the dialog, not to a failure notice", async () => {
    const blockers = { links: { notes: [{ id: "o1", title: "引用者" }], hidden_count: 0 }, own_links: 0, paragraphs: 0, pages: false };
    mocks.api.mockRejectedValue(new ApiError(409, JSON.stringify({ error: "split_blocked", ...blockers })));
    const { writer, addToast } = harness(true);
    expect(await writer.split("n1", BODY, choice)).toEqual({ kind: "blocked", blockers });
    expect(addToast).not.toHaveBeenCalled();
    expect(getAppState().data.nodes[0]!.markdown).toBe(BODY);
  });

  it("the text changed since the preview: told as such; any other refusal is reported once", async () => {
    mocks.api.mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "note_changed" })));
    const { writer, addToast } = harness(true);
    expect(await writer.split("n1", BODY, choice)).toEqual({ kind: "changed" });
    mocks.api.mockRejectedValueOnce(new ApiError(403, JSON.stringify({ error: "forbidden" })));
    expect(await writer.split("n1", BODY, choice)).toEqual({ kind: "refused" });
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it("preview: asks with dry_run; offline it does not ask", async () => {
    mocks.api.mockResolvedValue({ parts: [{ title: "A", lines: 2 }, { title: "B", lines: 2 }], blockers: { links: { notes: [], hidden_count: 0 }, own_links: 0, paragraphs: 0, pages: false } });
    const online = harness(true);
    expect(await online.writer.preview("n1", BODY, choice)).toMatchObject({ kind: "preview", parts: [{ title: "A" }, { title: "B" }] });
    expect(JSON.parse(String((splitCalls()[0]![1] as RequestInit).body)).dry_run).toBe(true);
    mocks.api.mockClear();
    expect(await harness(false).writer.preview("n1", BODY, choice)).toEqual({ kind: "offline" });
    expect(mocks.api).not.toHaveBeenCalled();
  });

  // The note's server, as far as these two requests go: a split cuts only the text it was previewed on (its hash);
  // a save whose base is the stored text is stored as sent, and one made from another text is merged, the later
  // write winning where both changed the same lines (services/nodeUpdate.ts). A split rewrites every line, so a
  // save made from the text before it brings that whole text back, beside the child notes holding the same parts
  // (backend noteSplit.integration.test.ts shows this on the real server).
  function fakeServer() {
    const server = { text: BODY, children: 0, saves: [] as string[] };
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    mocks.api.mockImplementation(async (path: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body)) as Record<string, string>;
      if (path.endsWith("/split")) {
        if (sent.body_hash !== sha(server.text)) throw new ApiError(409, JSON.stringify({ error: "note_changed" }));
        server.text = answer.note.markdown;
        server.children += 2;
        return answer;
      }
      server.saves.push(sent.markdown!);
      server.text = sent.markdown!; // the stored text, or the later write winning over the split's lines
      return { ...big, markdown: server.text };
    });
    return server;
  }
  // The save the editor makes after the split was queued: the note still shows its whole text (nothing is split
  // until the server says so), so that text is the save's base (noteWriter.patch: markdown + base_markdown).
  const typed = BODY.replace("a\n", "a, typed after the split was queued\n");
  const saveTyped = (online: boolean) => submitWrite({
    method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify({ markdown: typed, base_markdown: BODY }), online,
  });

  it("offline: a split queued and then an edit of the note: the edit is kept and the split is not made", async () => {
    const server = fakeServer();
    const { writer } = harness(false);
    expect(await writer.split("n1", BODY, choice)).toEqual({ kind: "queued" });
    expect(await saveTyped(false)).toEqual({ status: "queued" });
    expect(mocks.queue.map((w) => w.path)).toEqual(["/api/nodes/n1/split", "/api/nodes/n1"]);

    await flushPendingWrites();
    expect(server.text).toBe(typed);
    expect(server.children).toBe(0); // no child notes holding a second copy of the text
    expect(splitCalls()).toHaveLength(0);
    expect(mocks.queue).toHaveLength(0);
    expect(getRecoveryWrites()).toEqual([]); // nothing typed was refused
    expect(getAppState().toasts.map((toast) => toast.message)).toEqual([
      "Not split: the note was edited before the split could be sent. Split it again if you still want to.",
    ]);
  });

  it("an edit of another note behind the queued split does not stop it", async () => {
    const server = fakeServer();
    const { writer, addToast } = harness(false);
    expect(await writer.split("n1", BODY, choice)).toEqual({ kind: "queued" });
    await submitWrite({ method: "PATCH", path: "/api/nodes/n2", body: JSON.stringify({ markdown: "other", base_markdown: "" }), online: false });
    await flushPendingWrites();
    expect(splitCalls()).toHaveLength(1);
    expect(server.children).toBe(2);
    expect(addToast).not.toHaveBeenCalled();
  });
});
