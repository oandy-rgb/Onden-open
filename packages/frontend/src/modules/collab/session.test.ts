import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { clientEngineFor } from "./engine";
import type { CollabEngineKind } from "../../../../backend/src/services/collabFlag";
import { CollabSession, rejoinDelay, type EndReason } from "./session";
import { remoteCursors } from "./cursors";
import { TestRoom } from "../../test/helpers/collabTestRoom";

type CollabHold = ConstructorParameters<typeof CollabSession>[0]["hold"] extends (noteId: string) => infer H ? NonNullable<H> : never;

/** Every test below runs once per merge engine: the session does not know which one the room has. */
let kind: CollabEngineKind = "ot";
let loaded: Awaited<ReturnType<typeof clientEngineFor>>;
const engine = () => loaded;
let views: EditorView[] = [];
afterEach(() => { views.forEach((v) => v.destroy()); views = []; document.body.innerHTML = ""; vi.useRealTimers(); });
beforeEach(() => { vi.useFakeTimers(); });

/** An editor with a slot for the session's extension, as the markdown editor has. */
function editor(doc: string) {
  const slot = new Compartment();
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [slot.of([])] }) });
  views.push(view);
  return {
    view,
    host: { view: () => view, attach: (ext: Extension | null) => view.dispatch({ effects: slot.reconfigure(ext ?? []) }) },
  };
}

function hold() {
  const statuses: string[] = [];
  const released: { stored: boolean }[] = [];
  const h: CollabHold & { settle?: () => Promise<boolean> } = {
    handoff() {}, onEdit() {}, keep() {}, keepNow() {},
    status: (s) => { statuses.push(s); },
    onSettle: (fn) => { h.settle = fn; },
    release: (how) => { released.push(how); },
  };
  return { h, statuses, released };
}

async function join(doc: string, opts: { room?: TestRoom } = {}) {
  const room = opts.room ?? new TestRoom(doc, kind);
  const ed = editor(doc);
  const { h, statuses, released } = hold();
  const ended: EndReason[] = [];
  const others: { name: string; slot: number }[][] = [];
  const session = new CollabSession({
    noteId: "n", host: ed.host, transport: room.transport(),
    hold: () => h, onOthers: (o) => others.push(o), onEnd: (r) => ended.push(r),
    timing: { sendDebounceMs: 10, resendMs: 500, cursorMs: 10, troubleMs: 2000, silenceMs: 60_000, settleMs: 1000 },
  });
  expect(await session.start()).toBe("joined");
  return { room, ...ed, session, h, statuses, released, ended, others };
}
const type = (view: EditorView, at: number, insert: string) => view.dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
const compose = (view: EditorView, on: boolean) => view.contentDOM.dispatchEvent(new Event(on ? "compositionstart" : "compositionend"));

describe.each(["ot", "eg-walker"] as const)("engine %s", (of) => {
beforeEach(async () => { kind = of; loaded = await clientEngineFor(of === "ot" ? undefined : of); });

describe("a session in a room", () => {
  // The server can only tell that this page is still here from what the page sends (a lost network closes nothing).
  it("answers every heartbeat, also while an IME is composing", async () => {
    const { room, view, session } = await join("text");
    const [clientId] = room.streams.keys();
    const beat = () => room.streams.get(clientId!)!.handlers.frame({ kind: "heartbeat" });
    beat();
    compose(view, true);
    beat();
    expect(room.answers).toEqual([clientId, clientId]);
    compose(view, false);
    session.stop();
  });

  it("takes the room's text without that being the person's typing, and sends nothing for it", async () => {
    const room = new TestRoom("room text", kind);
    const { view, session } = await join("stale text", { room });
    expect(view.state.doc.toString()).toBe("room text");
    expect(engine().unconfirmed(view.state)).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(room.sends).toEqual([]);
    session.stop();
  });

  it("sends typing after a pause, once; the room's copy confirms it, and only the room's 'saved' makes it saved", async () => {
    const { room, view, statuses } = await join("hello");
    type(view, 5, "!");
    type(view, 6, "?");
    expect(statuses.at(-1)).toBe("unsaved");
    await vi.advanceTimersByTimeAsync(50);
    expect(room.sends).toHaveLength(1);
    expect(room.sends[0]).toMatchObject({ version: 0 });
    expect(room.sends[0]!.changes).toHaveLength(2);
    expect(engine().unconfirmed(view.state)).toBeNull(); // the room gave it back
    expect(statuses.at(-1)).toBe("saving"); // in the room, not in the note
    room.saved();
    expect(statuses.at(-1)).toBe("saved");
  });

  it("sends the same batch again with the same key when the room's copy does not come back", async () => {
    const { room, view } = await join("hello");
    room.held = true; // the stream says nothing
    type(view, 5, "!");
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(600);
    expect(room.sends).toHaveLength(2);
    expect(room.sends[1]!.key).toBe(room.sends[0]!.key);
    room.release();
    expect(room.engine.doc.toString()).toBe("hello!"); // taken once
  });

  it("another person's edit lands without moving the caret or the selection of what is being typed", async () => {
    const { room, view } = await join("one two three");
    view.dispatch({ selection: { anchor: 4, head: 7 } }); // "two" is selected
    room.type("other", 0, ">> ");
    expect(view.state.doc.toString()).toBe(">> one two three");
    const sel = view.state.selection.main;
    expect(view.state.doc.sliceString(sel.from, sel.to)).toBe("two");
    // typed text and a remote edit at the same place both stay
    type(view, view.state.doc.length, " end");
    room.type("other", view.state.doc.length - 4, "[x]");
    // two inserts at one point: engine A puts this editor's last; engine B orders them by the writers' ids (docs/decisions/body-insert-order.md)
    expect(view.state.doc.toString()).toBe(kind === "ot" ? ">> one two three[x] end" : ">> one two three end[x]");
  });

  it("two people typing at once end with the same text", async () => {
    const { room, view } = await join("abc");
    type(view, 3, "X");
    room.type("other", 3, "Y");
    await vi.advanceTimersByTimeAsync(100);
    expect(view.state.doc.toString()).toBe(room.engine.doc.toString());
    expect(engine().unconfirmed(view.state)).toBeNull();
  });

  it("shows the others and where they are, and the names go when they leave", async () => {
    const { room, view, others, session } = await join("hello world");
    const frames = (room as unknown as { streams: Map<string, { handlers: { frame: (f: unknown) => void } }> }).streams;
    const [clientId, stream] = [...frames.entries()][0]!;
    stream.handlers.frame({ kind: "participants", participants: [
      { client_id: clientId, name: "me", slot: 0, can_edit: true }, { client_id: "c9", name: "Ann", slot: 2, can_edit: true }] });
    expect(others.at(-1)).toEqual([{ name: "Ann", slot: 2 }]);
    stream.handlers.frame({ kind: "cursors", cursors: [{ client_id: "c9", version: 0, anchor: 6, head: 11 }] });
    expect(view.state.field(remoteCursors)).toMatchObject([{ name: "Ann", slot: 2, anchor: 6, head: 11 }]);
    expect(view.dom.querySelector(".cm-collab-caret")).not.toBeNull();
    expect(view.dom.querySelector(".cm-collab-selection")).not.toBeNull();
    // her caret stays on the same letter when text comes in before it
    room.type("c9", 0, ">> ");
    expect(view.state.field(remoteCursors)[0]).toMatchObject({ anchor: 9, head: 14 });
    stream.handlers.frame({ kind: "participants", participants: [{ client_id: clientId, name: "me", slot: 0, can_edit: true }] });
    expect(view.state.field(remoteCursors)).toEqual([]);
    expect(others.at(-1)).toEqual([]);
    session.stop();
  });
});

describe("a caret that cannot be placed", () => {
  it("is left out: the session goes on", async () => {
    const { room, session, view, ended } = await join("hello");
    const placing = vi.spyOn(engine(), "fromRoom").mockImplementation(() => { throw new RangeError("unknown_parent"); });
    const stream = [...room.streams.values()][0]!;
    stream.handlers.frame({ kind: "participants", participants: [{ client_id: "c9", name: "other", slot: 1, can_edit: true }] });
    stream.handlers.frame({ kind: "cursors", cursors: [{ client_id: "c9", version: 0, anchor: 1, head: 1 }] });
    expect(placing).toHaveBeenCalled();
    expect(view.state.field(remoteCursors, false) ?? []).toEqual([]);
    expect(ended).toEqual([]);
    placing.mockRestore();
    session.stop();
  });
});

describe("an IME is composing (zhuyin, pinyin, Japanese…)", () => {
  it("holds the room's updates while the phrase is half typed, and takes them the moment it ends", async () => {
    const { room, view } = await join("abc");
    compose(view, true);
    type(view, 3, "ㄅㄆ"); // the phrase so far
    const before = view.state.doc.toString();
    room.type("other", 0, "REMOTE ");
    room.type("other", 0, "AGAIN ");
    // nothing reached the editor: the composing text is the browser's until the candidate is chosen
    expect(view.state.doc.toString()).toBe(before);
    compose(view, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.state.doc.toString()).toBe("AGAIN REMOTE abcㄅㄆ");
  });

  it("does not move the composing span when the updates come after the phrase is chosen", async () => {
    const { room, view } = await join("前 後");
    view.dispatch({ selection: { anchor: 1 } });
    compose(view, true);
    type(view, 1, "你好"); // composing at the caret
    room.type("other", 3, "X"); // someone types after the composing text
    expect(view.state.doc.toString()).toBe("前你好 後");
    compose(view, false);
    await vi.advanceTimersByTimeAsync(0);
    // the phrase is whole, and the other person's letter is in the text exactly once
    expect(view.state.doc.toString().replace("X", "")).toBe("前你好 後");
    expect(view.state.doc.toString().split("X")).toHaveLength(2);
  });

  it("does not send a phrase that is half typed: the room sees it when the composition ends", async () => {
    const { room, view } = await join("abc");
    compose(view, true);
    type(view, 3, "ㄅ");
    type(view, 4, "ㄆ");
    await vi.advanceTimersByTimeAsync(500);
    expect(room.sends).toEqual([]);
    expect(room.engine.doc.toString()).toBe("abc");
    compose(view, false);
    await vi.advanceTimersByTimeAsync(100);
    expect(room.engine.doc.toString()).toBe("abcㄅㄆ");
  });

  it("what was typed before the phrase began still goes out while it is composed", async () => {
    const { room, view } = await join("abc");
    type(view, 3, "!"); // finished text, not yet sent
    compose(view, true);
    type(view, 4, "ㄅ");
    await vi.advanceTimersByTimeAsync(500);
    expect(room.engine.doc.toString()).toBe("abc!"); // the "!" went, the half-typed ㄅ did not
    compose(view, false);
    await vi.advanceTimersByTimeAsync(100);
    expect(room.engine.doc.toString()).toBe("abc!ㄅ");
  });

  it("holds the carets too, and sends no caret while composing", async () => {
    const { room, view } = await join("abc");
    compose(view, true);
    const frames = (room as unknown as { streams: Map<string, { handlers: { frame: (f: unknown) => void } }> }).streams;
    const [clientId, stream] = [...frames.entries()][0]!;
    stream.handlers.frame({ kind: "participants", participants: [{ client_id: clientId, name: "me", slot: 0, can_edit: true }, { client_id: "c9", name: "Ann", slot: 1, can_edit: true }] });
    expect(view.state.field(remoteCursors)).toEqual([]);
    compose(view, false);
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe("when the room cannot go on", () => {
  it.runIf(of === "ot")("a stream that stays down ends the session after a few seconds: the editor keeps its text and goes back to ordinary saving", async () => {
    const { room, view, ended, released, h } = await join("abc");
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(50);
    const stream = [...room.streams.values()][0]!;
    stream.handlers.down();
    await vi.advanceTimersByTimeAsync(1500);
    expect(ended).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toEqual(["connection"]);
    expect(released).toMatchObject([{ stored: false }]);
    expect(view.state.doc.toString()).toBe("abcd");
    expect(room.leaves).toHaveLength(1);
    void h;
  });

  /** The network goes: the stream drops and nothing gets through. */
  const cut = (room: TestRoom) => {
    const stream = [...room.streams.values()][0]!;
    room.failSend = room.failHere = "offline";
    room.held = true;
    stream.handlers.down();
    return stream;
  };

  it.runIf(of === "eg-walker")("cut for 9 seconds and back: still in the room, and what was typed meanwhile is in it once", async () => {
    const { room, view, ended, released, others, session } = await join("abc");
    const stream = cut(room);
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(9000);
    expect(ended).toEqual([]);
    expect(released).toEqual([]);
    expect(others.at(-1)).toEqual([]); // nobody is shown as here while the room cannot be reached
    room.failSend = room.failHere = null;
    room.held = false;
    stream.pending.length = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect(ended).toEqual([]);
    expect(room.engine.doc.toString()).toBe("abcd");
    expect(view.state.doc.toString()).toBe("abcd");
    expect(engine().unconfirmed(view.state)).toBeNull();
    session.stop();
  });

  it.runIf(of === "eg-walker")("the connection comes back while a word is being composed: the composition is not broken and both lines are kept", async () => {
    const { room, view, ended, session } = await join("abc");
    const stream = cut(room);
    await vi.advanceTimersByTimeAsync(3000);
    compose(view, true);
    type(view, 3, "ㄋ");
    room.failSend = room.failHere = null;
    room.held = false;
    stream.pending.length = 0;
    room.type("other", 0, "X");
    await vi.advanceTimersByTimeAsync(5000);
    expect(view.state.doc.toString()).toBe("abcㄋ"); // nothing lands under the composition
    view.dispatch({ changes: { from: 3, to: 4, insert: "你" }, userEvent: "input.type.compose" });
    compose(view, false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ended).toEqual([]);
    expect(room.engine.doc.toString()).toBe("Xabc你");
    expect(view.state.doc.toString()).toBe("Xabc你");
    session.stop();
  });

  it.runIf(of === "eg-walker")("cut, and the server that answers again no longer has the room: ends with the words still to be placed", async () => {
    const { room, view, ended, released } = await join("abc");
    cut(room);
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(9000);
    room.failSend = null;
    room.failHere = "behind";
    await vi.advanceTimersByTimeAsync(3000);
    expect(ended).toEqual(["behind"]);
    expect(released).toMatchObject([{ stored: false, left: { text: "abcd" } }]);
  });

  it.runIf(of === "eg-walker")("a stream that never comes back though the server answers ends the session in the end", async () => {
    const { room, ended } = await join("abc");
    // every stream opened anew breaks at once, as where a network does not carry it
    const down = () => [...room.streams.values()][0]!.handlers.down();
    down();
    for (let i = 0; i < 20 && ended.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(2100);
      if (ended.length === 0) down();
    }
    expect(ended).toEqual(["connection"]);
  });

  it.runIf(of === "eg-walker")("typed after it was taken as away, and the stream comes back by itself: still sent", async () => {
    const { room, view, ended, session } = await join("abc");
    const [stream] = [...room.streams.values()];
    stream!.handlers.down();
    room.failHere = "offline";
    await vi.advanceTimersByTimeAsync(9000);
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(1000);
    room.failHere = null;
    stream!.handlers.up();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toEqual([]);
    expect(room.engine.doc.toString()).toBe("abcd");
    session.stop();
  });

  it.runIf(of === "eg-walker")("cut off: what is not in the note yet waits on this device, and says so until the room is back", async () => {
    const { room, view, statuses, session } = await join("abc");
    const [stream] = [...room.streams.values()];
    stream!.handlers.down();
    room.failHere = "offline";
    await vi.advanceTimersByTimeAsync(9000);
    expect(statuses.at(-1)).toBe("saved"); // nothing was waiting
    type(view, 3, "d");
    expect(statuses.at(-1)).toBe("queued");
    room.failHere = null;
    stream!.handlers.up();
    expect(statuses.at(-1)).toBe("unsaved");
    await vi.advanceTimersByTimeAsync(100);
    room.saved();
    expect(statuses.at(-1)).toBe("saved");
    // typed first, then cut off
    room.failSend = "offline";
    type(view, 4, "e");
    await vi.advanceTimersByTimeAsync(100);
    expect(statuses.at(-1)).toBe("unsaved");
    stream!.handlers.down();
    room.failHere = "offline";
    await vi.advanceTimersByTimeAsync(9000);
    expect(statuses.at(-1)).toBe("queued");
    session.stop();
  });

  it.runIf(of === "eg-walker")("a stream that stays open and brings nothing ends the session in the end", async () => {
    const { room, view, ended } = await join("abc");
    room.held = true;
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(ended).toEqual(["connection"]);
  });

  it.runIf(of === "eg-walker")("typing that never gets through to a server that answers ends the session in the end", async () => {
    const { room, view, ended } = await join("abc");
    room.failSend = "offline";
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(ended).toEqual(["connection"]);
  });

  it.runIf(of === "eg-walker")("leaving with more unsent than one request may carry hands it all over", async () => {
    const { room, view, released, session } = await join("");
    cut(room);
    for (let i = 0; i < 450; i++) type(view, i, "a");
    await vi.advanceTimersByTimeAsync(3000);
    room.failSend = room.failHere = null;
    room.held = false;
    session.stop();
    await vi.advanceTimersByTimeAsync(100);
    room.saved();
    await vi.advanceTimersByTimeAsync(2000);
    expect(room.engine.doc.toString()).toBe("a".repeat(450));
    expect(released).toMatchObject([{ stored: true }]);
  });

  it.runIf(of === "eg-walker")("each request of a long hand-over goes on from what the room had after the one before", async () => {
    const { room, view, session } = await join("");
    cut(room);
    for (let i = 0; i < 450; i++) type(view, i, "a");
    await vi.advanceTimersByTimeAsync(3000);
    room.failSend = room.failHere = null;
    room.sends.length = 0;
    session.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(room.sends.map((s) => [s.version, s.changes.length])).toEqual([[0, 200], [200, 200], [400, 50]]);
  });

  it.runIf(of === "ot")("a hand-over whose changes only make sense together goes up whole", async () => {
    const { room, view, session } = await join("");
    for (let i = 0; i < 450; i++) type(view, i, "a");
    session.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(room.sends[0]!.changes).toHaveLength(450);
  });

  it.runIf(of === "eg-walker")("a break of ten minutes does not end the session: it is not a silent stream", async () => {
    const { room, view, ended, session } = await join("abc");
    cut(room);
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ended).toEqual([]);
    room.failSend = room.failHere = null;
    room.held = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ended).toEqual([]);
    expect(room.engine.doc.toString()).toBe("abcd");
    session.stop();
  });

  it.runIf(of === "eg-walker")("typing on behind a full request does not send that request anew", async () => {
    const { room, view, session } = await join("");
    room.held = true;
    for (let i = 0; i < 250; i++) type(view, i, "a");
    await vi.advanceTimersByTimeAsync(50);
    type(view, 250, "b");
    await vi.advanceTimersByTimeAsync(600);
    expect(new Set(room.sends.map((s) => s.key)).size).toBe(1);
    session.stop();
  });

  it.runIf(of === "eg-walker")("more typing than one request may carry goes in several", async () => {
    const { room, view, session } = await join("");
    cut(room);
    for (let i = 0; i < 450; i++) type(view, i, "a");
    await vi.advanceTimersByTimeAsync(3000);
    room.failSend = room.failHere = null;
    room.held = false;
    room.sends.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(Math.max(...room.sends.map((s) => s.changes.length))).toBe(200);
    expect(room.engine.doc.toString()).toBe("a".repeat(450));
    session.stop();
  });

  it("a short break mends itself: the browser reconnects and the room replays what was missed", async () => {
    const { room, view, ended } = await join("abc");
    const [clientId, stream] = [...room.streams.entries()][0]!;
    stream.handlers.down();
    room.held = true; // missed while down
    room.type("other", 3, "!");
    room.held = false;
    await vi.advanceTimersByTimeAsync(500);
    stream.handlers.up();
    stream.handlers.frame({ kind: "updates", from: 0, updates: room.engine.since(0)!.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ended).toEqual([]);
    expect(view.state.doc.toString()).toBe("abc!");
    void clientId;
  });

  it("a refusal, a room that cannot place the typing, or a closed room each end it with their own reason", async () => {
    for (const [fail, reason] of [["refused", "refused"], ["gone", "refused"], ["behind", "behind"]] as const) {
      const { room, view, ended, session } = await join("abc");
      room.failSend = fail;
      type(view, 3, "d");
      await vi.advanceTimersByTimeAsync(100);
      expect(ended).toEqual([reason]);
      expect(view.state.doc.toString()).toBe("abcd");
      void session;
    }
    const { room, ended } = await join("abc");
    [...room.streams.values()][0]!.handlers.frame({ kind: "closed", reason: "save_refused" });
    expect(ended).toEqual(["save_refused"]);
  });

  it("a person taken off the note is out at once", async () => {
    const { room, ended } = await join("abc");
    [...room.streams.values()][0]!.handlers.frame({ kind: "closed", reason: "removed" });
    expect(ended).toEqual(["removed"]);
  });

  it("a note moved to the trash ends it with its own reason, keeping the text", async () => {
    const { room, view, ended } = await join("abc");
    [...room.streams.values()][0]!.handlers.frame({ kind: "closed", reason: "gone" });
    expect(ended).toEqual(["gone"]);
    expect(view.state.doc.toString()).toBe("abc");
  });
});

describe("the server is upgraded to engine B while a page is in an engine A room", () => {
  it.runIf(of === "ot")("keeps the words the old room never took, and the next join is in the new room", async () => {
    const { room, view, ended, released } = await join("abc");
    // the restarted server has no room of the old id
    room.failSend = "behind";
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(100);
    expect(ended).toEqual(["behind"]);
    expect(released).toMatchObject([{ stored: false, left: { text: "abcd", own: true } }]);
    expect(rejoinDelay(ended[0]!, 0)).not.toBeNull();
    const upgraded = new TestRoom("abcd", "eg-walker");
    loaded = await clientEngineFor("eg-walker");
    const again = await join("abcd", { room: upgraded });
    type(again.view, 4, "e");
    await vi.advanceTimersByTimeAsync(100);
    expect(upgraded.engine.doc.toString()).toBe("abcde");
    again.session.stop();
  });
});

describe("joining again", () => {
  it("only after a room that was lost, and not for ever", () => {
    expect([rejoinDelay("behind", 0), rejoinDelay("connection", 1)]).toEqual([1000, 2000]);
    expect(rejoinDelay("behind", 5)).toBeNull();
    for (const reason of ["left", "refused", "removed", "save_refused", "gone"] as const) expect(rejoinDelay(reason, 0)).toBeNull();
  });
});

describe("when the room ends the text goes back to ordinary saving from what the editor knew the room to hold", () => {
  it("advances the fallback base only past stored edits when two echoes precede a partial save", async () => {
    const { room, view, released, h } = await join("abc");
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(20);
    type(view, 4, "e");
    await vi.advanceTimersByTimeAsync(20);
    const stream = [...room.streams.values()][0]!.handlers;
    stream.frame({ kind: "saved", version: 1 });
    const result = h.settle!();
    stream.frame({ kind: "closed", reason: "save_refused" });
    expect(await result).toBe(false);
    expect(released).toEqual([{ stored: false, base: "abcd", left: expect.objectContaining({ base: "abcd", end: "abcde" }) }]);
  });

  it("the base is the room's text at the last version this editor took in, without its own unconfirmed typing", async () => {
    const { room, view, released } = await join("one two");
    room.type("other", 7, " three"); // taken in
    room.held = true;
    room.type("other", 0, "X "); // the room has it, this editor never receives it
    type(view, view.state.doc.length, " mine"); // this editor's own, unconfirmed
    [...room.streams.values()][0]!.handlers.frame({ kind: "closed", reason: "save_refused" });
    expect(released).toEqual([{ stored: false, base: "one two three", left: expect.objectContaining({ base: "one two", end: "one two three mine", own: true }) }]);
    expect(view.state.doc.toString()).toBe("one two three mine");
  });
});

describe("leaving", () => {
  it("a delayed echo and save of the first batch cannot release the last batch on exit", async () => {
    const { room, view, session, released } = await join("abc");
    room.held = true;
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(20);
    type(view, 4, "e");
    session.stop();
    const settled = session.settle();
    const stream = [...room.streams.values()][0]!;
    stream.handlers.frame(stream.pending.shift()!);
    stream.handlers.frame({ kind: "saved", version: 1 });
    await vi.advanceTimersByTimeAsync(20);
    expect(released).toEqual([]);
    room.release();
    room.saved();
    expect(await settled).toBe(true);
    expect(released).toMatchObject([{ stored: true }]);
  });

  it("gives the room the last words, waits until the room says they are stored, then leaves without saving the note again", async () => {
    const { room, view, session, released, ended } = await join("abc");
    type(view, 3, "d"); // not even sent yet
    session.stop();
    await vi.advanceTimersByTimeAsync(10);
    expect(room.engine.doc.toString()).toBe("abcd");
    expect(released).toEqual([]);
    room.saved();
    await vi.advanceTimersByTimeAsync(10);
    expect(released).toMatchObject([{ stored: true }]);
    expect(room.leaves).toHaveLength(1);
    expect(ended).toEqual(["left"]);
  });

  it("with nothing left to store it leaves at once", async () => {
    const { room, session, released } = await join("abc");
    session.stop();
    expect(released).toMatchObject([{ stored: true }]);
    expect(room.leaves).toHaveLength(1);
  });

  it("when the room never says it stored the words, they are saved the ordinary way instead of lost", async () => {
    const { room, view, session, released } = await join("abc");
    type(view, 3, "d");
    session.stop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(room.engine.doc.toString()).toBe("abcd");
    expect(released).toMatchObject([{ stored: false }]);
  });

  it("when the last words cannot even be sent they are saved the ordinary way", async () => {
    const { room, view, session, released } = await join("abc");
    room.failSend = "behind";
    type(view, 3, "d");
    session.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(released).toMatchObject([{ stored: false }]);
  });

  it("settle (sign-out, reload) waits for the room to store, and says no when it does not", async () => {
    const { room, view, h } = await join("abc");
    type(view, 3, "d");
    const waiting = h.settle!();
    await vi.advanceTimersByTimeAsync(20);
    room.saved();
    await expect(waiting).resolves.toBe(true);
    type(view, 4, "e");
    const never = h.settle!();
    await vi.advanceTimersByTimeAsync(1100);
    await expect(never).resolves.toBe(false);
  });
});

describe("what a page may take as saved", () => {
  it("joining says nothing about it: text the room has not stored is not the page's to take, so leaving waits for the note to hold it", async () => {
    const room = new TestRoom("abc");
    room.type("other", 3, " unstored");
    const { session, released } = await join("abc", { room });
    session.stop();
    await vi.advanceTimersByTimeAsync(20);
    expect(released).toEqual([]);
    room.saved();
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toMatchObject([{ stored: true }]);
  });

  it("another person's unstored words make the note 'saving' here too, until the room says they are in it", async () => {
    const { room, statuses, session } = await join("abc");
    room.type("other", 3, "!");
    expect(statuses.at(-1)).toBe("saving");
    room.saved();
    expect(statuses.at(-1)).toBe("saved");
    session.stop();
  });

  it("signing out waits for this person's own words only, not for someone who goes on typing", async () => {
    const { room, view, h } = await join("abc");
    type(view, 3, "d");
    await vi.advanceTimersByTimeAsync(50);
    room.saved();
    room.type("other", 0, "x"); // theirs, not stored yet
    await expect(h.settle!()).resolves.toBe(true);
    type(view, view.state.doc.length, "e");
    const waiting = h.settle!();
    await vi.advanceTimersByTimeAsync(20);
    room.saved();
    room.type("other", 0, "y");
    await expect(waiting).resolves.toBe(true);
  });

  it("signing out is refused while this person's own words have not reached the room", async () => {
    const { room, view, h } = await join("abc");
    room.held = true; // the room's copy does not come back
    type(view, 3, "d");
    const waiting = h.settle!();
    await vi.advanceTimersByTimeAsync(1100);
    await expect(waiting).resolves.toBe(false);
  });

  it("signing out is refused when this person types again while it waits", async () => {
    const { room, view, h } = await join("abc");
    type(view, 3, "d");
    const waiting = h.settle!();
    await vi.advanceTimersByTimeAsync(20);
    type(view, 4, "e");
    await vi.advanceTimersByTimeAsync(50);
    room.saved();
    await expect(waiting).resolves.toBe(false);
  });

  it("the next visit waits for the one being handed back, then asks to start over so what was typed meanwhile is saved first", async () => {
    const { room, view, session } = await join("abc");
    type(view, 3, "d");
    session.stop();
    const next = editor("abcd");
    const again = new CollabSession({ noteId: "n", host: next.host, transport: room.transport(), hold: () => hold().h, onOthers: () => {}, onEnd: () => {} });
    let result: string | null = null;
    void again.start().then((r) => { result = r; });
    await vi.advanceTimersByTimeAsync(20);
    expect(result).toBeNull();
    room.saved();
    await vi.advanceTimersByTimeAsync(20);
    expect(result).toBe("raced");
  });
});

describe("starting", () => {
  it("without a room (offline, no access) it just says so and touches nothing", async () => {
    const room = new TestRoom("abc", kind);
    room.failJoin = true;
    const ed = editor("abc");
    const session = new CollabSession({ noteId: "n", host: ed.host, transport: room.transport(), hold: () => hold().h, onOthers: () => {}, onEnd: () => {} });
    expect(await session.start()).toBe("unavailable");
    expect(ed.view.state.doc.toString()).toBe("abc");
  });

  it("typing while the join is on its way means the text is not the one the room was built from: start again", async () => {
    const room = new TestRoom("abc", kind);
    const ed = editor("abc");
    const session = new CollabSession({ noteId: "n", host: ed.host, transport: room.transport(), hold: () => hold().h, onOthers: () => {}, onEnd: () => {} });
    const starting = session.start();
    type(ed.view, 3, "!");
    expect(await starting).toBe("raced");
    expect(room.leaves).toHaveLength(1);
  });
});
});
