// The editor's side of "words go first": no session is started while typed words are still to be sent, and one is once they are.
import { act, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";

const note = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    unsent: true, status: "queued", started: 0, flushed: true,
    /** Resolves when the note's typing record is open. */
    opened: Promise.resolve(),
    /** Run while the next join is under way; what that `start` then answers. */
    during: undefined as undefined | (() => void),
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
vi.mock("../modules/collab/session", () => ({
  CollabSession: class {
    async start() {
      note.state.started++;
      const during = note.state.during;
      note.state.during = undefined;
      if (!during) return "joined";
      during();
      return "unavailable";
    }
    stop() {}
    flushNow() {}
  },
}));

import CollabBridge from "../modules/collab/CollabBridge";

afterEach(() => { Object.assign(note.state, { unsent: true, status: "queued", started: 0, flushed: true, opened: Promise.resolve(), during: undefined }); });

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
