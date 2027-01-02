import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { CollabSession } from "../modules/collab/session";
import { TestRoom } from "./helpers/collabTestRoom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// While a live-editing room keeps a note's body (modules/collab, experiment), the draft only shows the text: no autosave of the body,
// no adopting a row the sync brings, an honest save status, and a way back to ordinary saving when the room ends.
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertNode: vi.fn(async () => null),
  flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api } = await import("../lib/api");
const { resetAppState, getAppState, setData } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { editNoteText, resetDraftForNode, typeIntoDraft, flushPendingSave, applyRemoteNode, prepareEditorForExit, queuedDraftOutcome, __resetDraftStateForTests } = await import("../lib/data/draftActions");
const { beginBodyRewrite, restoreOverviewDraft } = await import("../lib/data/draftRewrite");
const { holdNoteForRoom } = await import("../lib/data/draftRoomHold");

const note = { id: "a", title: "A", slug: "a", markdown: "stored", source_type: "manual" as const, node_type: "content" as const };
type Sent = { markdown?: string; base_markdown?: string; title?: string };
const sent: Sent[] = [];

function setup(markdown = "stored") {
  resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...note, markdown }] }, selectedId: "a", online: true });
  resetDraftForNode({ ...note, markdown });
}

beforeEach(() => {
  vi.useFakeTimers();
  bindAccountStorage("unit-test-account", "");
  __resetDraftStateForTests();
  sent.length = 0;
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    // the room is gone, so nothing can be handed back to it, and the note reads as the server last had it
    if (path.startsWith("/api/collab")) return { stored: false } as never;
    if (init?.method === undefined) return note as never;
    const body = JSON.parse(String(init?.body ?? "{}")) as Sent;
    sent.push(body);
    return { ...note, markdown: body.markdown ?? note.markdown, title: body.title ?? note.title } as never;
  });
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); vi.mocked(api).mockReset(); vi.useRealTimers(); });

describe("a note held by a live-editing room", () => {
  it("shows the room's text as the draft and never saves it as a body save of its own", async () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    typeIntoDraft("a", { markdown: "stored and typed" });
    typeIntoDraft("a", { markdown: "stored and typed, and another person's words" });
    await vi.advanceTimersByTimeAsync(5000);
    await flushPendingSave();
    expect(sent).toEqual([]);
    expect(getAppState().overviewDraft).toBe("stored and typed, and another person's words");
    hold.release({ stored: true });
  });

  it("a row the sync brings does not replace the room's newer text", async () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    typeIntoDraft("a", { markdown: "newer, in the room" });
    applyRemoteNode({ ...note, markdown: "older, from the last store" });
    expect(getAppState().overviewDraft).toBe("newer, in the room");
    hold.release({ stored: true });
  });

  it("words that wait for the room are waiting, not refused, though nothing of them is in the queue", () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    typeIntoDraft("a", { markdown: "typed while cut off" });
    hold.status("queued");
    expect(getAppState().saveStatus).toBe("queued");
    expect(queuedDraftOutcome("a")).toBe("queued");
    hold.status("saved");
    hold.release({ stored: true });
  });

  it("the save status is the room's word: unsaved, saving, saved", () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    hold.status("unsaved");
    expect(getAppState().saveStatus).toBe("unsaved");
    hold.status("saving");
    expect(getAppState().saveStatus).toBe("saving");
    hold.status("saved");
    expect(getAppState().saveStatus).toBe("saved");
    hold.release({ stored: true });
  });

  it("a title sends no body even if room typing follows before autosave", async () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    typeIntoDraft("a", { title: "New title" });
    typeIntoDraft("a", { markdown: "room text" });
    hold.status("saving");
    await vi.advanceTimersByTimeAsync(3000);
    await flushPendingSave();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "New title" });
    expect(sent[0]).not.toHaveProperty("markdown");
    expect(sent[0]).not.toHaveProperty("base_markdown");
    expect(getAppState()).toMatchObject({ overviewDraft: "room text", saveStatus: "saving" });
    hold.release({ stored: true });
  });

  it("only one room at a time, and only for the note the editor shows", () => {
    setup();
    expect(holdNoteForRoom("another")).toBeNull();
    const hold = holdNoteForRoom("a")!;
    expect(holdNoteForRoom("a")).toBeNull();
    hold.release({ stored: true });
    expect(holdNoteForRoom("a")).not.toBeNull();
  });

  describe("when the room ends", () => {
    it("with the text stored by the room nothing is saved again", async () => {
      setup();
      const hold = holdNoteForRoom("a")!;
      typeIntoDraft("a", { markdown: "typed in the room" });
      hold.release({ stored: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(sent).toEqual([]);
      expect(getAppState().saveStatus).toBe("saved");
    });

    it("without it, the text goes back to ordinary saving, merged onto the stored body", async () => {
      setup("stored");
      const hold = holdNoteForRoom("a")!;
      typeIntoDraft("a", { markdown: "typed in the room" });
      hold.release({ stored: false });
      expect(getAppState().saveStatus).toBe("unsaved");
      await vi.advanceTimersByTimeAsync(3000);
      await flushPendingSave();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ markdown: "typed in the room", base_markdown: "stored" });
    });

    it("merges from the base the editor knew, not from a row the sync moved past it", async () => {
      setup("stored");
      const hold = holdNoteForRoom("a")!;
      typeIntoDraft("a", { markdown: "stored, mine" });
      // the sync brought another person's words into the row while the room held the note; this editor never got them
      setData((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, markdown: "stored, theirs" })) }));
      hold.release({ stored: false, base: "stored" });
      await vi.advanceTimersByTimeAsync(3000);
      await flushPendingSave();
      expect(sent[0]).toMatchObject({ markdown: "stored, mine", base_markdown: "stored" });
    });

    it("the same text as the stored body is simply saved", () => {
      setup("stored");
      const hold = holdNoteForRoom("a")!;
      hold.release({ stored: false });
      expect(getAppState().saveStatus).toBe("saved");
      expect(sent).toEqual([]);
    });

    it("if the editor has moved on, the room's last text is that note's own save, never the other note's", async () => {
      setup("stored");
      const hold = holdNoteForRoom("a")!;
      typeIntoDraft("a", { markdown: "typed in the room" });
      const other = { ...note, id: "b", title: "B", slug: "b", markdown: "other note" };
      resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...note, markdown: "stored" }, other] }, selectedId: "b", online: true });
      resetDraftForNode(other);
      hold.release({ stored: false });
      await vi.advanceTimersByTimeAsync(3000);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ markdown: "typed in the room", base_markdown: "stored" });
      expect(getAppState().overviewDraft).toBe("other note");
    });
  });

  it("signing out waits for the room to store the text, and does not go on without it", async () => {
    setup();
    const hold = holdNoteForRoom("a")!;
    typeIntoDraft("a", { markdown: "typed in the room" });
    let settled = false;
    hold.onSettle(async () => { settled = true; return false; });
    await expect(prepareEditorForExit()).resolves.toBe(false);
    expect(settled).toBe(true);
    hold.release({ stored: true });
  });
});

it.each(["refusal", "leave timeout", "disconnect", "reopen", "reopen timeout", "note edit"])("saves echoed typing through the draft after %s", async reason => {
  setup();
  const room = new TestRoom("stored");
  const slot = new Compartment();
  const view = new EditorView({ state: EditorState.create({ doc: "stored", extensions: [
    slot.of([]), EditorView.updateListener.of(update => {
      if (update.docChanged) typeIntoDraft("a", { markdown: update.state.doc.toString() });
    }),
  ] }) });
  const session = new CollabSession({
    noteId: "a", host: { view: () => view, attach: ext => view.dispatch({ effects: slot.reconfigure(ext ?? []) }) },
    transport: room.transport(), hold: holdNoteForRoom, onOthers() {}, onEnd() {},
    timing: { sendDebounceMs: 10, settleMs: 100, troubleMs: 100 },
  });
  try {
    expect(await session.start()).toBe("joined");
    if (reason === "note edit") expect(await editNoteText("a", body => body + "!")).toBe("applied");
    else view.dispatch({ changes: { from: 6, insert: "!" }, userEvent: "input.type" });
    await vi.advanceTimersByTimeAsync(20);
    expect(getAppState().saveStatus).toBe("saving");
    const { handlers } = [...room.streams.values()][0]!;
    if (reason.startsWith("reopen")) {
      session.stop();
      resetDraftForNode(null);
      resetDraftForNode(note);
      expect(getAppState().overviewDraft).toBe("stored!");
      expect(holdNoteForRoom("a")).toBeNull();
      typeIntoDraft("a", { markdown: "stored! next" });
      if (reason === "reopen") room.saved();
      await vi.advanceTimersByTimeAsync(1800);
      await flushPendingSave();
      expect(sent).toMatchObject([{ markdown: "stored! next", base_markdown: reason === "reopen" ? "stored!" : "stored" }]);
      return;
    }
    if (reason === "refusal" || reason === "note edit") handlers.frame({ kind: "closed", reason: "save_refused" });
    else if (reason === "disconnect") {
      // one break is stayed through: the session gives up when every stream opened anew breaks too
      for (let broke = 0; broke < 4; broke++) { [...room.streams.values()][0]!.handlers.down(); await vi.advanceTimersByTimeAsync(110); }
      expect(room.leaves).toHaveLength(1);
    }
    else session.stop();
    await vi.advanceTimersByTimeAsync(150);
    await flushPendingSave();
    expect(sent).toMatchObject([{ markdown: "stored!", base_markdown: "stored" }]);
  } finally { session.stop(); view.destroy(); }
});

it("does not restore or rewrite over unsaved room typing, and leaves unrelated notes alone", async () => {
  setup();
  const hold = holdNoteForRoom("a")!;
  typeIntoDraft("a", { markdown: "stored!" });
  hold.status("unsaved");
  const settle = vi.fn(async () => false);
  hold.onSettle(settle);
  const restore = vi.fn(async () => ({ ...note, markdown: "old text" }));
  expect(await restoreOverviewDraft("other", async () => {})).toBe(true);
  expect(settle).not.toHaveBeenCalled();
  expect(await restoreOverviewDraft("a", restore)).toBe(false);
  expect(await beginBodyRewrite(note)).toBeNull();
  expect(restore).not.toHaveBeenCalled();
  hold.release({ stored: false, base: "stored" });
  await flushPendingSave();
  expect(sent).toMatchObject([{ markdown: "stored!", base_markdown: "stored" }]);
});

it("keeps typing that arrives while a restore is in flight", async () => {
  setup();
  const hold = holdNoteForRoom("a")!;
  hold.onSettle(async () => true);
  expect(await restoreOverviewDraft("a", async () => {
    typeIntoDraft("a", { markdown: "new typing" });
    hold.status("unsaved");
    return { ...note, markdown: "old text" };
  })).toBe(true);
  expect(getAppState()).toMatchObject({ overviewDraft: "new typing", saveStatus: "unsaved" });
  hold.release({ stored: false, base: "stored" });
  await flushPendingSave();
  expect(sent).toMatchObject([{ markdown: "new typing" }]);
});
