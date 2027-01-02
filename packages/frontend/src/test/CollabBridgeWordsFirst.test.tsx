// The editor's side of "words go first": no session is started while typed words are still to be sent, and one is once they are.
import { act, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";

const note = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    unsent: true, status: "queued", started: 0, flushed: true,
    /** What `start` answers while nothing runs during it. */
    answer: "joined" as "joined" | "unavailable",
    /** Resolves when the note's typing record is open. */
    opened: Promise.resolve(),
    /** Run while the next join is under way; what that `start` then answers. */
    during: undefined as undefined | (() => void),
    /** The joined session's way to say its room is over. */
    end: undefined as undefined | ((reason: "behind" | "refused", mayRejoin: boolean) => void),
  };
  const tell = () => listeners.forEach((l) => l());
  return {
    state, listeners,
    unsentNow() { state.unsent = true; state.status = "queued"; tell(); },
    sent() { state.unsent = false; state.status = "saved"; tell(); },
  };
});

vi.mock("../lib/data", () => ({
  isBrowserOnline: () => true,
  loadCollabChannel: async () => ({ collabChannel: {}, collabFailure: () => "offline", holdNoteForRoom: () => null, resumeLeftRooms: async () => {} }),
  drafts: {
    flush: async () => note.state.flushed,
    typingOpened: () => note.state.opened,
    unsentTyping: () => note.state.unsent,
    useSnapshot: () => ({
      status: useSyncExternalStore((l) => { note.listeners.add(l); return () => note.listeners.delete(l); }, () => note.state.status),
    }),
  },
}));
vi.mock("../modules/collab/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("../modules/collab/session")>(),
  CollabSession: class {
    constructor(o: { onEnd: (reason: "behind" | "refused", mayRejoin: boolean) => void }) { note.state.end = o.onEnd; }
    async start() {
      note.state.started++;
      const during = note.state.during;
      note.state.during = undefined;
      if (!during) return note.state.answer;
      during();
      return "unavailable";
    }
    stop() {}
    flushNow() {}
  },
}));

import CollabBridge from "../modules/collab/CollabBridge";
import type { NoteEditorHandle } from "../modules/types";

afterEach(() => { Object.assign(note.state, { unsent: true, status: "queued", started: 0, flushed: true, opened: Promise.resolve(), during: undefined, end: undefined, answer: "joined" }); });

it("joins the room only once the typed words are sent", async () => {
  render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
  await act(async () => {});
  expect(note.state.started).toBe(0);
  await act(async () => { note.sent(); });
  expect(note.state.started).toBe(1);
});

it("asks whether words are unsent only once the typing record is open", async () => {
  // (until then the record says nothing of the words an earlier page left)
  note.state.unsent = false;
  note.state.status = "saved";
  let open!: () => void;
  note.state.opened = new Promise<void>((resolve) => { open = resolve; });
  render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
  await act(async () => {});
  expect(note.state.started).toBe(0);
  await act(async () => { note.unsentNow(); open(); });
  expect(note.state.started).toBe(0);
  await act(async () => { note.sent(); });
  expect(note.state.started).toBe(1);
});

it("asks again after a join that did not go through with words unsent", async () => {
  note.state.unsent = false;
  note.state.status = "saved";
  note.state.during = () => note.unsentNow();
  render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
  await act(async () => {});
  expect(note.state.started).toBe(1);
  await act(async () => { note.sent(); });
  expect(note.state.started).toBe(2);
});

it("joins later where what is waiting could not be saved first", async () => {
  note.state.flushed = false;
  render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
  await act(async () => {});
  expect(note.state.started).toBe(0);
  note.state.flushed = true;
  await act(async () => { note.sent(); });
  expect(note.state.started).toBe(1);
});

it("joins again after a room that was lost, and not after a refusal", async () => {
  vi.useFakeTimers();
  try {
    Object.assign(note.state, { unsent: false, status: "saved" });
    render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
    await act(async () => {});
    expect(note.state.started).toBe(1);
    await act(async () => { note.state.end!("behind", true); await vi.advanceTimersByTimeAsync(1100); });
    expect(note.state.started).toBe(2);
    await act(async () => { note.state.end!("refused", true); await vi.advanceTimersByTimeAsync(60_000); });
    expect(note.state.started).toBe(2);
  } finally { vi.useRealTimers(); }
});

it("keeps trying to get back after the words that held it up are sent, while the server is still coming up", async () => {
  vi.useFakeTimers();
  try {
    Object.assign(note.state, { unsent: false, status: "saved" });
    render(<CollabBridge noteId="n" editorRef={{ current: null }} />);
    await act(async () => {});
    note.state.answer = "unavailable";
    await act(async () => { note.unsentNow(); note.state.end!("behind", true); await vi.advanceTimersByTimeAsync(1100); });
    expect(note.state.started).toBe(1); // (the words go first)
    await act(async () => { note.sent(); });
    expect(note.state.started).toBe(2);
    note.state.answer = "joined";
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(note.state.started).toBe(3);
  } finally { vi.useRealTimers(); }
});

it("waits for the word being composed to be done, however long, before it joins", async () => {
  vi.useFakeTimers();
  try {
    Object.assign(note.state, { unsent: false, status: "saved" });
    const view = { composing: true };
    render(<CollabBridge noteId="n" editorRef={{ current: { roomView: () => view } as unknown as NoteEditorHandle }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(note.state.started).toBe(0);
    view.composing = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(note.state.started).toBe(1);
  } finally { vi.useRealTimers(); }
});
