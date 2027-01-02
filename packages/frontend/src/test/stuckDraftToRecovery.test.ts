import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingWrite } from "../lib/localDb";
import fc from "fast-check";
import { PROPS_RUNS, seedFrom } from "./helpers/propsConfig";
import { threeWayMergeBody } from "../../../backend/src/services/eventLog/bodyMerge";

// A queued draft the person moves to recovery because it was stuck left the queue without reaching the server, so the
// page must not call it saved (#2818). The real queue, drafts and recovery run; only the server and the disk are fakes.
const disk = vi.hoisted(() => ({ rows: [] as (PendingWrite & { rejection?: string })[], next: 1 }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => disk.rows.filter((row) => row.rejection === undefined).map((row) => ({ ...row }))),
  addPendingWrite: vi.fn(async (method: string, path: string, body: string | null, idem_key: string | null) => {
    disk.rows.push({ id: disk.next++, method, path, body, idem_key, attempts: 0 });
  }),
  replacePendingWrite: vi.fn(async () => false),
  clearPendingWrite: vi.fn(async (id: number) => { disk.rows = disk.rows.filter((row) => row.id !== id); }),
  bumpPendingWriteAttempt: vi.fn(async (id: number) => ++disk.rows.find((row) => row.id === id)!.attempts),
  rejectPendingWrite: vi.fn(async (write: PendingWrite, reason: string) => {
    const row = disk.rows.find((each) => each.id === write.id)!;
    row.rejection = reason;
    return { ...row, rejection: reason };
  }),
  getRejectedWrites: vi.fn(async () => disk.rows.filter((row) => row.rejection !== undefined)),
  dismissRejectedWrite: vi.fn(async (write: PendingWrite) => { disk.rows = disk.rows.filter((row) => row.id !== write.id); }),
  catchUpWithOtherTabs: vi.fn(async () => {}),
  getOldestPendingWriteAt: vi.fn(async () => null),
  upsertNode: vi.fn(async () => {}),
  flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api, ApiError } = await import("../lib/api");
const { resetAppState, getAppState, setData } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { setPending, getPendingCount, STUCK_AFTER_ATTEMPTS } = await import("../lib/data/syncStatus");
const { enqueue, flushPendingWrites, moveStuckWritesToRecovery, stopWriteRetry, getReplayRejectionRevision } = await import("../lib/data/writeQueue");
const { getRecoveryWrites, refreshRecoveryWrites, getQueuedToRecoveryRevision, removeRecoveryWrite, settleAcceptedSave, partlyInNote, wasCarried, withoutRefusedBase, preserveDirectRejection, subscribeRecovery, rememberPartlyInNote, onNoteSaveTaken } = await import("../lib/data/writeRecovery");
const { applyRemoteNode, resetDraftForNode, queuedDraftOutcome, saveDraft, flushPendingSave, typeIntoDraft, readOverviewDraft, __resetDraftStateForTests } = await import("../lib/data/draftActions");

const other = { id: "z", title: "Z", slug: "z", markdown: "z", source_type: "manual" as const, node_type: "content" as const };
const note = { id: "a", title: "A", slug: "a", markdown: "before", source_type: "manual" as const, node_type: "content" as const };

async function queueDraft(text: string) {
  vi.mocked(api).mockRejectedValue(new ApiError(500, "{}"));
  typeIntoDraft("a", { markdown: text });
  await saveDraft("a");
  expect(getAppState().saveStatus).toBe("queued");
}
const holding = (text: string) => getRecoveryWrites().filter((write) => write.body?.includes(text));

/** The note on a server that merges with the backend's own three-way merge. */
function server(markdown: string) {
  const held = { markdown, sent: [] as { markdown?: string; base_markdown?: string }[] };
  vi.mocked(api).mockReset().mockImplementation(async (_path, init) => {
    const body = JSON.parse(String(init!.body)) as { markdown: string; base_markdown: string };
    held.sent.push(body);
    held.markdown = threeWayMergeBody(body.base_markdown, body.markdown, held.markdown).merged;
    return { ...note, markdown: held.markdown };
  });
  return held;
}
async function moveStuck(text: string) {
  await queueDraft(text);
  for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
  await moveStuckWritesToRecovery();
  expect(getAppState().saveStatus).toBe("rejected");
}
async function refuse(text: string) {
  await queueDraft(text);
  vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
  await flushPendingWrites();
  expect(getAppState().saveStatus).toBe("rejected");
}

/** Another device's text reaches this one: the store has the server's note, and the open editor takes it. */
function arrives(markdown: string, title = note.title) {
  const theirs = { ...note, markdown, title };
  setData((state) => ({ ...state, nodes: [theirs] }));
  return theirs;
}
beforeEach(async () => {
  vi.mocked(api).mockReset();
  localStorage.clear();
  bindAccountStorage("unit-test-account", "");
  disk.rows = []; disk.next = 1;
  await refreshRecoveryWrites();
  setPending(0);
  __resetDraftStateForTests();
  resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
  resetDraftForNode(note);
});
afterEach(() => { stopWriteRetry(); __resetDraftStateForTests(); resetAppState(); });

describe("a queued draft that leaves the queue", () => {
  it("is not called saved when it was stuck and moved to recovery, which holds the words once", async () => {
    await queueDraft("words only this device has");
    for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
    await expect(moveStuckWritesToRecovery()).resolves.toBe(1);
    expect(getPendingCount()).toBe(0);
    expect(getAppState().saveStatus).toBe("rejected");
    expect(queuedDraftOutcome("a")).toBe("rejected");
    // Not a refusal: the workspace is not locked for a permission recheck while the server keeps failing.
    expect(getReplayRejectionRevision()).toBe(0);
    expect(holding("words only this device has")).toHaveLength(1);
  });

  it.each([["moved there as stuck", moveStuck], ["refused with 403", refuse]])(
    "is sent once by one press of retry after it was %s", async (_how, leave) => {
      await leave("words to retry");
      const held = server("before");
      await saveDraft("a");
      expect(held.sent).toEqual([expect.objectContaining({ markdown: "words to retry", base_markdown: "before" })]);
      expect(held.markdown).toBe("words to retry");
      expect(getAppState().saveStatus).toBe("saved");
    });

  it("does not double the words when the server had stored them and only answered 500", async () => {
    await moveStuck("stored, answered 500");
    const held = server("stored, answered 500");
    await saveDraft("a");
    // Made from the text before the queued save, so the server sees the same change it already has.
    expect(held.sent).toEqual([expect.objectContaining({ markdown: "stored, answered 500", base_markdown: "before" })]);
    expect(held.markdown).toBe("stored, answered 500");
    expect(getAppState().saveStatus).toBe("saved");
  });

  it.each([
    ["changed again", "before\nfirst sentence, then a second"],
    ["deleted again", "before"],
  ])("offers no retry once another device's text is in the editor, so it cannot be doubled when it is %s", async (_what, later) => {
    await refuse("before\nwords of this device");
    applyRemoteNode(arrives("before\nfirst sentence"));
    expect(readOverviewDraft("a")?.markdown).toBe("before\nfirst sentence");
    expect(getAppState().saveStatus).not.toBe("rejected");
    const held = server(later);
    await saveDraft("a");
    expect(held.sent).toEqual([]);
    expect(held.markdown).toBe(later);
    expect(holding("words of this device")).toHaveLength(1);
  });

  it("offers no retry when the note is reopened on another device's text", async () => {
    await refuse("before\nwords of this device");
    resetDraftForNode(other);
    resetDraftForNode(arrives("before\nfirst sentence"));
    expect(getAppState().saveStatus).not.toBe("rejected");
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([]);
    expect(holding("words of this device")).toHaveLength(1);
  });

  it("keeps the retry when the note is reopened still showing the refused text", async () => {
    await refuse("words to keep");
    resetDraftForNode(other);
    resetDraftForNode(getAppState().data.nodes.find((each) => each.id === "a")!);
    expect(getAppState().saveStatus).toBe("rejected");
    const held = server("before");
    await saveDraft("a");
    expect(held.markdown).toBe("words to keep");
  });

  it("is sent from the last accepted text even after its recovery copy was discarded", async () => {
    await moveStuck("discarded copy");
    for (const write of getRecoveryWrites()) await removeRecoveryWrite(write.id);
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([expect.objectContaining({ markdown: "discarded copy", base_markdown: "before" })]);
  });

  it("sends a refused title again", async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(503, "offline"));
    typeIntoDraft("a", { title: "New name" });
    await saveDraft("a");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([expect.objectContaining({ title: "New name" })]);
  });

  it("is saved once the server takes it", async () => {
    await queueDraft("offline text");
    vi.mocked(api).mockReset().mockResolvedValue({ ...note, markdown: "offline text" });
    await flushPendingWrites();
    expect(getPendingCount()).toBe(0);
    expect(getAppState().saveStatus).toBe("saved");
    expect(getRecoveryWrites()).toEqual([]);
  });

  it("counts a refused replay once", async () => {
    await queueDraft("refused text");
    const before = getReplayRejectionRevision(), kept = getQueuedToRecoveryRevision();
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    expect(getReplayRejectionRevision()).toBe(before + 1);
    expect(getQueuedToRecoveryRevision()).toBe(kept + 1);
    expect(getAppState().saveStatus).toBe("rejected");
    expect(holding("refused text")).toHaveLength(1);
  });
});

describe("the recovery card follows its words", () => {
  const cards = () => getRecoveryWrites();
  /** Words refused with 403: one card. */
  async function carded(text: string) { await refuse(text); expect(cards()).toHaveLength(1); }

  it("goes when a retry pressed while the server is down is later taken from the queue", async () => {
    await carded("before\nwords");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(500, "{}"));
    await saveDraft("a");
    expect(cards()).toHaveLength(1);
    const held = server("before");
    await flushPendingWrites();
    expect(held.markdown).toBe("before\nwords");
    expect(cards()).toEqual([]);
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("goes when another device saved another line at the same moment", async () => {
    await carded("before\nwords");
    const held = server("their line\nbefore");
    await saveDraft("a");
    expect(held.markdown).toBe("their line\nbefore\nwords");
    expect(cards()).toEqual([]);
  });

  it("goes after a reload, once the queued retry is taken", async () => {
    await carded("before\nwords");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(500, "{}"));
    await saveDraft("a");
    __resetDraftStateForTests();
    await refreshRecoveryWrites();
    const held = server("before");
    await flushPendingWrites();
    expect(held.markdown).toBe("before\nwords");
    expect(cards()).toEqual([]);
  });

  /** A save of this device the server accepted. */
  const accepted = (body: { markdown?: string; base_markdown?: string; title?: string }) =>
    settleAcceptedSave({ method: "PATCH", path: "/api/nodes/a", body: JSON.stringify(body) }, { ...note, ...body });

  it.each([
    ["only a title", { title: "New name" }],
    ["the same word typed elsewhere", { base_markdown: "before", markdown: "好\nbefore" }],
    ["the word inside another line", { base_markdown: "before", markdown: "before\n不好" }],
    ["the same line, typed on another text", { base_markdown: "theirs", markdown: "before\n好" }],
  ])("stays when the accepted save sent %s", async (_what, body) => {
    await carded("before\n好");
    await accepted(body);
    expect(cards()).toHaveLength(1);
  });

  it.each([
    ["the end of the note typed again", "before", "before\nbefore", "new\nbefore"],
    ["a task line typed again", "- [ ] 單字\n", "- [ ] 單字\n- [ ] 單字\n", "今天\n- [ ] 單字\n"],
    ["two lines typed again", "a\nb\n", "a\nb\na\nb\n", "今天\na\nb\n"],
    ["one character typed again", "哈", "哈哈", "真哈"],
  ])("stays when the refused words repeat the note and only the top was saved (%s)", async (_case, was, mine, sent) => {
    const own = { ...note, markdown: was };
    __resetDraftStateForTests();
    resetAppState({ data: { ...noWorkspaceData, nodes: [own] }, selectedId: "a", online: true });
    resetDraftForNode(own);
    await refuse(mine);
    expect(cards()).toHaveLength(1);
    await accepted({ base_markdown: was, markdown: sent });
    expect(cards()).toHaveLength(1);
  });

  // Each line the refused change added must be in the save at least as many times as in the refused text.
  it.each([
    ["a rename only", "哈", "哈哈", { base_markdown: "哈", markdown: "哈", title: "New name" }],
    ["a rename only, task line", "- [ ] 單字\n", "- [ ] 單字\n- [ ] 單字\n", { base_markdown: "- [ ] 單字\n", markdown: "- [ ] 單字\n", title: "New name" }],
    ["a rename only, a number typed again", "牛奶\n100", "牛奶\n100\n100", { base_markdown: "牛奶\n100", markdown: "牛奶\n100", title: "New name" }],
    ["fewer copies typed again", "哈", "哈哈哈", { base_markdown: "哈", markdown: "哈哈" }],
    ["fewer lines typed again", "100\n", "100\n100\n100\n", { base_markdown: "100\n", markdown: "100\n100\n" }],
    ["the middle left out", "好", "好好。", { base_markdown: "好", markdown: "好。" }],
    ["a line typed between two equal ones", "牛奶\n100\n100", "牛奶\n100\n100\n100", { base_markdown: "牛奶\n100\n100", markdown: "牛奶\n100\n新的一行\n100" }],
    ["a line only taken out, then the top typed", "a\nb\nc", "a\nc", { base_markdown: "a\nb\nc", markdown: "top\na\nb\nc" }],
  ])("stays when a save holds less than the refused words (%s)", async (_case, was, mine, body) => {
    const own = { ...note, markdown: was };
    __resetDraftStateForTests();
    resetAppState({ data: { ...noWorkspaceData, nodes: [own] }, selectedId: "a", online: true });
    resetDraftForNode(own);
    await refuse(mine);
    expect(cards()).toHaveLength(1);
    await accepted(body);
    expect(cards()).toHaveLength(1);
  });

  it("goes when the repeated words were sent, with more typed before them", async () => {
    await carded("before\nbefore");
    await accepted({ base_markdown: "before", markdown: "new\nbefore\nbefore" });
    expect(cards()).toEqual([]);
  });

  // The refused line is not in the save as it was: counting lines cannot tell "more typed after it" from "changed",
  // so the card stays (one too many, closed by hand) rather than risk dropping words.
  it("stays when more was typed after the words on the same line before they were saved", async () => {
    await carded("before\nwords");
    server("before");
    typeIntoDraft("a", { markdown: "before\nwords and more" });
    await saveDraft("a");
    expect(cards()).toHaveLength(1);
  });

  it("goes when the refused line was saved and more was typed on a line of its own after it", async () => {
    await carded("before\nwords");
    server("before");
    typeIntoDraft("a", { markdown: "before\nwords\nand more" });
    await saveDraft("a");
    expect(cards()).toEqual([]);
  });

  it("stays, and is called partly in the note, when only one of its lines was sent again", async () => {
    await carded("before\nfirst\nsecond");
    await accepted({ base_markdown: "before", markdown: "before\nfirst" });
    expect(cards()).toHaveLength(1);
    expect(partlyInNote(cards()[0]!)).toBe(true);
  });

  it("tells the page when a card becomes partly in the note, and only then", async () => {
    await carded("before\nfirst\nsecond");
    const told = vi.fn();
    const stop = subscribeRecovery(told);
    await accepted({ title: "New name" });
    expect(told).not.toHaveBeenCalled();
    const drawn = getRecoveryWrites();
    await accepted({ base_markdown: "before", markdown: "before\nfirst" });
    stop();
    expect(told).toHaveBeenCalledTimes(1);
    // a new list: the page draws again only when it is another one
    expect(getRecoveryWrites()).not.toBe(drawn);
  });

  it("remembers the 50 newest cards that are partly in the note", async () => {
    await carded("before\nwords");
    const [card] = cards();
    const says = (idemKey: string) => partlyInNote({ ...card!, idemKey });
    rememberPartlyInNote(Array.from({ length: 50 }, (_, i) => `key-${i}`));
    expect(says("key-0")).toBe(true);
    rememberPartlyInNote(["key-50"]);
    expect([says("key-0"), says("key-1"), says("key-50")]).toEqual([false, true, true]);
  });

  it.each([
    ["before", "會議。", "會議取消。", "活動取消。會議。"],
    ["before", "會議", "會議\n取消", "活動\n取消\n改天再約"],
    ["before", "before", "before\n100", "昨天\n買菜\n100\n謝謝"],
    ["before", "before", "before\n好", "before!\n別的\n好"],
    ["before", "", "好", "別台寫的\n好\n三行"],
  ])("stays when somebody else's words only look like it (%s): %s -> %s", async (_case, was, mine, theirs) => {
    const own = { ...note, markdown: was };
    __resetDraftStateForTests();
    resetAppState({ data: { ...noWorkspaceData, nodes: [own] }, selectedId: "a", online: true });
    resetDraftForNode(own);
    await refuse(mine);
    applyRemoteNode(arrives(theirs));
    server(theirs);
    typeIntoDraft("a", { markdown: `${theirs}\n新的一行` });
    await saveDraft("a");
    expect(cards()).toHaveLength(1);
  });

  it("keeps the retry, and sends the words, when another device only renamed the note", async () => {
    await carded("before\nwords");
    applyRemoteNode(arrives("before", "Renamed there"));
    expect(readOverviewDraft("a")).toEqual({ title: "Renamed there", markdown: "before\nwords" });
    expect(getAppState().saveStatus).toBe("rejected");
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([expect.objectContaining({ markdown: "before\nwords", base_markdown: "before" })]);
    expect(held.sent[0]).not.toHaveProperty("title");
    expect(cards()).toEqual([]);
  });

  it("keeps the retry when a note renamed elsewhere is opened again", async () => {
    await carded("before\nwords");
    resetDraftForNode(other);
    resetDraftForNode(arrives("before", "Renamed there"));
    expect(readOverviewDraft("a")?.markdown).toBe("before\nwords");
    const held = server("before");
    await saveDraft("a");
    expect(held.markdown).toBe("before\nwords");
    expect(cards()).toEqual([]);
  });

  // The server took `words`, as typed back after more: a later save made on that text keeps it as its base, although a
  // card holds the same text (cards stay on purpose; whether the server has the text is another question).
  it("typed on, taken back and typed again on the refused line: the line is there once", async () => {
    await refuse("before\nwords");
    const held = server("before");
    for (const text of ["before\nwords and more", "before\nwords", "before\nwords again"]) {
      typeIntoDraft("a", { markdown: text });
      await saveDraft("a");
    }
    expect(held.markdown).toBe("before\nwords again");
  });

  // A save whose base is its own text changes nothing on the server: its answer, not what was sent, is what it holds.
  it("goes by the text the server answered with, not the text that was sent", async () => {
    const save = (base_markdown: string, markdown: string) =>
      ({ method: "PATCH", path: "/api/nodes/a", body: JSON.stringify({ base_markdown, markdown }) });
    for (const [idemKey, base, value] of [["one", "before", "befor"], ["two", "befor", "before"]]) {
      // No local database in this test: the card is listed all the same, only its durable copy fails.
      await preserveDirectRejection({ ...save(base!, value!), method: "PATCH", idemKey: idemKey! }, "Denied", new ApiError(403, "Denied")).catch(() => {});
    }
    expect(getRecoveryWrites()).toHaveLength(2);
    await settleAcceptedSave(save("befor", "befor"), { ...note, markdown: "before" });
    expect(JSON.parse(withoutRefusedBase(save("before", "before again")).body!).base_markdown).toBe("before");
  });

  // What a listener does with an answer it takes for the note's row is show its text (sentNoteRow.ts).
  it("hands on the answer only where it is the note's own row", async () => {
    const told: [string, unknown][] = [];
    onNoteSaveTaken((id, row) => { told.push([id, row]); });
    const row = { ...note, markdown: "stored" };
    for (const answer of [row, { ...row, id: "z" }, { deduped: true }, null]) {
      await settleAcceptedSave({ method: "PATCH", path: "/api/nodes/a", body: JSON.stringify({ markdown: "stored" }) }, answer);
    }
    expect(told).toEqual([["a", row], ["a", null], ["a", null], ["a", null]]);
  });

  it("deleting a letter that was refused twice ends with the text typed", async () => {
    await refuse("befor");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    typeIntoDraft("a", { markdown: "before" });
    await saveDraft("a");
    const held = server("before");
    for (const text of ["befor", "beforb"]) {
      typeIntoDraft("a", { markdown: text });
      await saveDraft("a");
    }
    expect(held.markdown).toBe("beforb");
  });

  const refusedSave = async (markdown: string) => {
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    typeIntoDraft("a", { markdown });
    await saveDraft("a");
  };

  // The two refused texts were each typed on the other: the base must lead back to the text the server has.
  it("saves the deleted letter after two refusals that undo each other", async () => {
    await refuse("befor");
    await refusedSave("before");
    const held = server("before");
    typeIntoDraft("a", { markdown: "befor" });
    await saveDraft("a");
    expect(held.markdown).toBe("befor");
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("sends from the text the server has after both refusals came from the queue", async () => {
    await refuse("befor");
    await refuse("before");
    const held = server("before");
    typeIntoDraft("a", { markdown: "beforb" });
    await saveDraft("a");
    expect(held.markdown).toBe("beforb");
  });

  // The third refusal repeats the first request byte for byte: the one kept copy must not move past the second.
  it("still finds the server's text when the same refused save comes back", async () => {
    await refuse("befor");
    await refuse("before");
    await refuse("befor");
    const held = server("before");
    typeIntoDraft("a", { markdown: "befor" });
    await saveDraft("a");
    expect(held.markdown).toBe("befor");
    expect(getAppState().saveStatus).toBe("saved");
  });

  // Offline, one field changed twice, both refused: the newer is sent (and refused) first, the replaced older one after.
  // The panel goes by the order the saves were made, not by the order the refusals came in (#3305).
  it("shows the newer of two refused changes of one field, before any reload", async () => {
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    for (const value of ["AUTHOR-ONE", "AUTHOR-TWO"]) {
      await enqueue({ method: "PUT", path: "/api/nodes/a/attributes/author", body: JSON.stringify({ value }), idemKey: value });
    }
    await flushPendingWrites();
    await flushPendingWrites();
    expect(getRecoveryWrites().map((write) => write.text)).toEqual(["AUTHOR-TWO"]);
  });

  // Cleared and refused from the queue: no words, no card, and the blank is still nobody's base (#3313).
  it("sends from the server's text after a clearing of the whole note was refused from the queue", async () => {
    await queueDraft("");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    expect(getRecoveryWrites()).toEqual([]);
    const held = server("before");
    typeIntoDraft("a", { markdown: "c" });
    await saveDraft("a");
    expect(held.markdown).toBe("c");
    expect(held.sent).toEqual([expect.objectContaining({ base_markdown: "before" })]);
  });

  // The retry is accepted with the server's line merged in, so its answer is not the text it sent. A save typed on that
  // text still goes with it: falling back to an older base would add the retried lines a second time.
  it("adds the words once when more was typed on a retry that was still waiting to be sent", async () => {
    await queueDraft("before\nT0x");
    applyRemoteNode(arrives("theirs\nbefore\nT0x"));
    await moveStuck("theirs\nbefore\nT0x\nT1x");
    await saveDraft("a");
    typeIntoDraft("a", { markdown: "theirs\nbefore\nT0x\nT1x\nT2x" });
    await saveDraft("a");
    const held = server("theirs\nbefore");
    await flushPendingWrites();
    await flushPendingWrites();
    expect(held.markdown).toBe("theirs\nbefore\nT1x\nT2x");
    // T0x was typed on a line the server never had: its card stays and says part of it is in the note.
    expect(cards().map(partlyInNote)).toEqual([true]);
  });

  it("no longer offers a retry once another save has carried the words", async () => {
    await carded("before\nwords");
    await accepted({ base_markdown: "before", markdown: "before\nwords" });
    expect(cards()).toEqual([]);
    expect(getAppState().saveStatus).toBe("saved");
  });
});

// The person's text is the oracle, not the editor: the editor takes the server's answer, so a line the merge doubled
// shows there too. A reload starts again from what the editor shows (refused words not queued are only in a card).
describe("one device typing on its last line, with refusals, retries and reloads", () => {
  const RUNS = Number(process.env.SAME_LINE_RUNS ?? 300);
  const FIRST = seedFrom("SAME_LINE_SEED");
  it(`the note ends with exactly the text typed (${RUNS} orders from seed ${FIRST})`, async () => {
    const failures: string[] = [];
    for (let seed = FIRST; seed < FIRST + RUNS && failures.length < 3; seed++) {
      const pick = random(seed);
      localStorage.clear(); bindAccountStorage("unit-test-account", "");
      disk.rows = []; disk.next = 1; await refreshRecoveryWrites(); setPending(0);
      __resetDraftStateForTests();
      resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
      resetDraftForNode(note);

      let held = "before", mode: "up" | "down" | "refuse" = "up", typed = "before";
      const answered = new Set<string>();
      vi.mocked(api).mockReset().mockImplementation(async (_path, init) => {
        if (mode === "down") throw new ApiError(500, "{}");
        const key = new Headers(init!.headers).get("Idempotency-Key")!;
        if (answered.has(key)) return { deduped: true };
        if (mode === "refuse") throw new ApiError(403, "Denied");
        const body = JSON.parse(String(init!.body)) as { markdown?: string; base_markdown?: string };
        if (body.markdown !== undefined) held = threeWayMergeBody(body.base_markdown!, body.markdown, held).merged;
        answered.add(key);
        return { ...note, markdown: held };
      });
      /** What a reload shows: the server's note, with this device's queued text over it. */
      const shown = () => disk.rows.filter((row) => row.rejection === undefined).reduce((seen, row) => {
        const body = JSON.parse(row.body!) as { markdown: string; base_markdown: string };
        return { ...seen, markdown: threeWayMergeBody(body.base_markdown, body.markdown, seen.markdown).merged };
      }, { ...note, markdown: held });
      const type = async (edit: (text: string) => string) => {
        typed = edit(typed);
        typeIntoDraft("a", { markdown: typed });
        await flushPendingSave();
      };

      const steps: string[] = [];
      for (let i = 0; i < 16 && !failures.some((f) => f.startsWith(`seed ${seed}:`)); i++) {
        const what = pick(9);
        if (what <= 1) { const c = "xyz"[pick(3)]!; steps.push(`add ${c}`); await type((text) => text + c); }
        else if (what === 2) { steps.push("delete"); await type((text) => text.endsWith("\n") || !text.length ? text : text.slice(0, -1)); }
        else if (what === 3) { steps.push("newline"); await type((text) => `${text}\nw`); }
        else if (what === 4) {
          steps.push("refused line");
          mode = "refuse"; await type((text) => `${text}\nr`);
          mode = "up";
        } else if (what === 5) {
          if (getAppState().saveStatus !== "rejected") continue;
          steps.push("retry"); await saveDraft("a");
        } else if (what === 7) {
          // Two refused saves in a row that undo each other: the next delete goes back to one of them.
          const last = typed.slice(-1);
          if (!last || last === "\n") continue;
          steps.push("refused delete and put back");
          mode = "refuse";
          await type((text) => text.slice(0, -1));
          await type((text) => text + last);
          mode = "up";
        } else if (what === 8) {
          // A delete refused only when the queue sends it, then put back and refused at once: each was typed on the other.
          // Not down to an empty note: a refused emptying keeps no card to follow back (a separate, known gap).
          const last = typed.slice(-1);
          if (!last || last === "\n" || !typed.slice(0, -1).trim()) continue;
          steps.push("refused flip");
          mode = "down";
          await type((text) => text.slice(0, -1));
          mode = "refuse";
          await flushPendingWrites();
          await type((text) => text + last);
          mode = "up";
          steps.push("delete");
          typed = typed.slice(0, -1);
          typeIntoDraft("a", { markdown: typed });
          await saveDraft("a");
          steps.push("add b");
          await type((text) => `${text}b`);
        } else {
          steps.push("reload");
          await flushPendingSave();
          __resetDraftStateForTests();
          await refreshRecoveryWrites();
          const row = shown();
          resetAppState({ data: { ...noWorkspaceData, nodes: [row] }, selectedId: "a", online: true });
          resetDraftForNode(row);
          typed = readOverviewDraft("a")!.markdown;
        }
        const editor = readOverviewDraft("a")!.markdown;
        if (editor !== typed) failures.push(`seed ${seed}: editor ${JSON.stringify(editor)}, typed ${JSON.stringify(typed)} [${steps.join(", ")}]`);
      }
      if (failures.some((f) => f.startsWith(`seed ${seed}:`))) { stopWriteRetry(); continue; }
      mode = "up";
      steps.push("add e");
      await type((text) => `${text}e`);
      for (let i = 0; i < 3; i++) await flushPendingWrites();
      if (held !== typed) failures.push(`seed ${seed}: note ${JSON.stringify(held)}, typed ${JSON.stringify(typed)} [${steps.join(", ")}]`);
      stopWriteRetry();
    }
    expect(failures).toEqual([]);
  }, 300_000);
});

/** Numbers from a seed, so a failing run can be run again. */
function random(seed: number) {
  return (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 65536) % n; };
}

/** How many times each line is in `text`: the oracle counts repeated lines, as cardFate.ts does. */
function lineCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

describe("in any order of offline, retry, reload, refusal and the other device's saves", () => {
  const RUNS = Number(process.env.CARD_FATE_RUNS ?? 300);
  const FIRST = seedFrom("CARD_FATE_SEED");
  it(`every typed line ends once in the note or in a card, never lost (${RUNS} orders from seed ${FIRST})`, async () => {
    const failures: string[] = [];
    for (let seed = FIRST; seed < FIRST + RUNS && failures.length < 3; seed++) {
      const pick = random(seed);
      localStorage.clear(); bindAccountStorage("unit-test-account", "");
      disk.rows = []; disk.next = 1; await refreshRecoveryWrites(); setPending(0);
      __resetDraftStateForTests();
      resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
      resetDraftForNode(note);

      let held = { markdown: "before", title: "A" }, mode: "up" | "down" | "refuse" = "up";
      const answered = new Set<string>();
      /** The lines of each save of this device the server accepted. */
      const accepted: Map<string, number>[] = [];
      vi.mocked(api).mockReset().mockImplementation(async (_path, init) => {
        if (mode === "down") throw new ApiError(500, "{}");
        const key = new Headers(init!.headers).get("Idempotency-Key")!;
        if (answered.has(key)) return { deduped: true };
        if (mode === "refuse") throw new ApiError(403, "Denied");
        const body = JSON.parse(String(init!.body)) as { title?: string; markdown?: string; base_markdown?: string };
        if (body.markdown !== undefined) held = { ...held, markdown: threeWayMergeBody(body.base_markdown!, body.markdown, held.markdown).merged };
        if (body.title !== undefined) held = { ...held, title: body.title };
        answered.add(key);
        if (body.markdown !== undefined) accepted.push(lineCounts(body.markdown));
        return { ...note, ...held };
      });
      /** What a sync shows: the server's note, with this device's queued text over it. */
      const shown = () => disk.rows.filter((row) => row.rejection === undefined).reduce((seen, row) => {
        const body = JSON.parse(row.body!) as { markdown: string; base_markdown: string };
        return { ...seen, markdown: threeWayMergeBody(body.base_markdown, body.markdown, seen.markdown).merged };
      }, { ...note, ...held });
      const sync = () => {
        const row = shown();
        setData((state) => ({ ...state, nodes: [row] }));
        applyRemoteNode(row);
      };

      const typed: string[] = [], steps: string[] = [];
      const step = async (what: number) => {
        const before = getRecoveryWrites();
        if (what === 10) {
          // A short line that the other device writes too: it must never stand for this one.
          const line = ["好", "100", "取消"][pick(3)]!;
          steps.push(`type ${line}`);
          typeIntoDraft("a", { markdown: `${readOverviewDraft("a")!.markdown}\n${line}` });
          await flushPendingSave();
        } else if (what === 11) {
          // The other device rewrites the whole note with lines that look like ours.
          held = { ...held, markdown: "好\n100\n取消\nbefore!" };
          steps.push("their rewrite");
          sync();
        } else if (what === 0 || what === 9) {
          // 9: the server refuses this very save (not one from the queue).
          const was = mode;
          if (what === 9) mode = "refuse";
          const line = `T${typed.length}x`;
          typed.push(line);
          steps.push(`type ${line}`);
          typeIntoDraft("a", { markdown: `${readOverviewDraft("a")!.markdown}\n${line}` });
          await flushPendingSave();
          if (what === 9) { mode = was; steps.push("(refused)"); }
        } else if (what === 1) { mode = "down"; steps.push("offline"); }
        else if (what === 2) { mode = "up"; steps.push("online"); await flushPendingWrites(); sync(); }
        else if (what === 3) {
          if (getAppState().saveStatus !== "rejected") return;
          steps.push("retry");
          await saveDraft("a");
        } else if (what === 4) {
          steps.push("reload");
          await flushPendingSave();
          __resetDraftStateForTests();
          await refreshRecoveryWrites();
          const row = shown();
          resetAppState({ data: { ...noWorkspaceData, nodes: [row] }, selectedId: "a", online: true });
          resetDraftForNode(row);
        } else if (what === 5) {
          const was = mode;
          mode = "refuse"; steps.push("refusal");
          await flushPendingWrites();
          mode = was;
        } else if (what === 6) {
          held = { ...held, markdown: `theirs ${steps.length}\n${held.markdown}` };
          steps.push("their line");
          sync();
        } else if (what === 7) {
          held = { ...held, title: `T ${steps.length}` };
          steps.push("their rename");
          sync();
        } else {
          steps.push("stuck");
          const was = mode;
          mode = "down";
          for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
          await moveStuckWritesToRecovery();
          mode = was;
        }
        // A card goes only when one accepted save of this device held every line its change added.
        const left = new Set(getRecoveryWrites().map((write) => write.id));
        for (const card of before) {
          if (left.has(card.id) || !wasCarried(card.id)) continue;
          const body = JSON.parse(card.body!) as { markdown?: string; base_markdown?: string };
          const old = lineCounts(body.base_markdown ?? "");
          const added = [...lineCounts(body.markdown ?? "")].filter(([line, n]) => n > (old.get(line) ?? 0));
          if (!accepted.some((lines) => added.every(([line, n]) => (lines.get(line) ?? 0) >= n))) failures.push(`seed ${seed}: a card went without its words [${steps.join(", ")}]`);
        }
      };
      for (let i = 0; i < 14; i++) await step(pick(12));
      mode = "up";
      await flushPendingSave();
      for (let i = 0; i < 3; i++) await flushPendingWrites();

      for (const line of typed) {
        const inNote = held.markdown.split("\n").filter((each) => each === line).length;
        const inCards = getRecoveryWrites().filter((write) => write.noteText?.markdown.split("\n").includes(line));
        // A card shows the whole text it sent; the words it is FOR are those its change added.
        const cardsForIt = inCards.filter((write) => !String(JSON.parse(write.body!).base_markdown).split("\n").includes(line));
        const wrong = inNote > 1 ? "twice in the note"
          : !inNote && !inCards.length && !accepted.some((lines) => lines.has(line)) ? "lost"
            : inNote && cardsForIt.some((write) => !partlyInNote(write)) ? "in the note and in a card that does not say so" : "";
        if (wrong) { failures.push(`seed ${seed}: ${line} ${wrong} [${steps.join(", ")}] note=${JSON.stringify(held.markdown)}`); break; }
      }
      stopWriteRetry();
    }
    expect(failures).toEqual([]);
  }, 120_000);
});

// The same shape as "more was typed on a retry that was still waiting to be sent" above, over how many lines the other
// device has and how many saves are typed on the waiting retry: whatever the counts, each typed line arrives once.
describe("saves typed on a retry that is still waiting to be sent", () => {
  it("add each line once", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), async (others, later) => {
        localStorage.clear(); bindAccountStorage("unit-test-account", "");
        disk.rows = []; disk.next = 1; await refreshRecoveryWrites(); setPending(0);
        __resetDraftStateForTests();
        resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
        resetDraftForNode(note);

        const theirs = Array.from({ length: others }, (_, i) => `theirs ${i}`);
        await queueDraft("before\nT0x");
        applyRemoteNode(arrives([...theirs, "before", "T0x"].join("\n")));
        let text = [...theirs, "before", "T0x", "T1x"].join("\n");
        await moveStuck(text);
        await saveDraft("a"); // the server is still down: the retry waits in the queue
        const typed = ["T1x"];
        for (let n = 2; n < 2 + later; n++) {
          typed.push(`T${n}x`);
          text += `\nT${n}x`;
          typeIntoDraft("a", { markdown: text });
          await saveDraft("a");
        }
        const held = server([...theirs, "before"].join("\n"));
        await flushPendingWrites();
        await flushPendingWrites();
        const lines = held.markdown.split("\n");
        for (const line of [...theirs, ...typed]) expect({ line, times: lines.filter((each) => each === line).length, text: held.markdown }).toEqual({ line, times: 1, text: held.markdown });
      }),
      { seed: seedFrom("WAITING_RETRY_SEED"), numRuns: Math.ceil(PROPS_RUNS / 10) },
    );
  }, process.env.PROPS_RUNS ? 600_000 : undefined);
});
