// A first launch with example notes opens the welcome note (not a blank journal page),
// once; the app opening today's journal by itself says nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

let preference: "today" | "resume" = "today";
vi.mock("../lib/launchPreference", () => ({ getLaunchPreference: () => preference }));

import { useLandingNote } from "../hooks/useLandingNote";
import { beginFirstRunLanding, consumeFirstRunLanding, finishFirstRunLanding } from "../lib/firstRunLanding";
import { noWorkspaceData } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import * as prefs from "../lib/prefs";
import { reads } from "../lib/data";

const note = (id: string) => ({ id, title: id, slug: id, markdown: "", source_type: "manual", node_type: "content", hidden: false });
const ui = { setMode: vi.fn(), setNotesView: vi.fn(), setOverviewMobileTab: vi.fn() };
const loc = { view: "notes", nodeId: null, lens: "editor" } as never;

// The landing asks the backend first whether the database waits for another device's notes; an ordinary one does not.
let waiting = false;
beforeEach(() => {
  vi.restoreAllMocks(); localStorage.clear(); resetAppState(); consumeFirstRunLanding(); vi.clearAllMocks();
  waiting = false;
  preference = "today";
  vi.spyOn(reads.workspace, "waitingForJoin").mockImplementation(async () => waiting);
});

describe("useLandingNote on a brand-new workspace", () => {
  it("waits for the examples, then opens the first one instead of today's journal", () => {
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => null);
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [] } });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    act(() => { beginFirstRunLanding(); setAppState({ data: { ...noWorkspaceData, nodes: [note("w1")] } as never }); });
    expect(openNote).not.toHaveBeenCalled();
    expect(openDailyNote).not.toHaveBeenCalled();
    act(() => finishFirstRunLanding("w1"));
    expect(openNote).toHaveBeenCalledWith("w1");
    expect(openDailyNote).not.toHaveBeenCalled();
  });

  it("starts today's journal without announcing it when there is no welcome note", async () => {
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => null);
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [note("a")] } as never });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(reads.workspace.waitingForJoin).toHaveBeenCalledTimes(1);
    expect(openDailyNote).toHaveBeenCalledWith(expect.objectContaining({ announce: false }));
  });
});

// A database waiting for another device's notes (a desktop offering 「加入我的裝置」, still empty) makes nothing on its own: a today's
// note started by the landing would make it "used" and the join would be refused (backend services/stampedJoin.ts databaseJoinReadiness, its `waiting`).
describe("useLandingNote on a database waiting for another device's notes", () => {
  it("starts no today's note, and the launch still ends (on the empty notes screen)", async () => {
    waiting = true;
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => "today");
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [{ ...note("tag"), node_type: "class_tag" }] } as never });
    const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(openDailyNote).not.toHaveBeenCalled();
    expect(openNote).not.toHaveBeenCalled();
    expect(result.current.landed).toBe(true);
  });
});

// Finding or starting today's note can wait (for the spaces list, a slow server). The note the
// person — or an e2e test — opens in the meantime stays open: the landing neither selects today's
// note nor falls back (PR 1953's critical e2e run: the title box showed today's date instead).
describe("useLandingNote while today's note is still on its way", () => {
  it("leaves a note opened meanwhile alone, and does not fall back", async () => {
    const openNote = vi.fn();
    let arrive: (id: string | null) => void = () => {};
    let asked: { stillWanted?: () => boolean } | undefined;
    const openDailyNote = vi.fn((options?: { stillWanted?: () => boolean }) => { asked = options; return new Promise<string | null>((done) => { arrive = done; }); });
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [note("a"), note("b")] } as never });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(asked?.stillWanted?.()).toBe(true);
    act(() => setAppState({ selectedId: "b" })); // the person opens another note
    expect(asked?.stillWanted?.()).toBe(false);
    await act(async () => arrive(null)); // not opened: still no fallback over their choice
    expect(openNote).not.toHaveBeenCalled();
    expect(ui.setOverviewMobileTab).not.toHaveBeenCalled();
  });

  it("still lands on today's note when nothing else was opened", async () => {
    const openNote = vi.fn();
    const openDailyNote = vi.fn(async () => "today");
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [note("a")] } as never });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(ui.setOverviewMobileTab).toHaveBeenCalledWith("edit");
  });
});

// With notes in the workspace the launch never ends on an empty editor.
describe("useLandingNote when its setting has nothing to open", () => {
  const dated = (id: string, updated_at: string) => ({ ...note(id), updated_at });

  it("opens the note left open last time when today's note could not be started", async () => {
    vi.spyOn(prefs, "getPref").mockImplementation((pref) => pref === prefs.PREFS.lastLocation ? "?node=b" : null);
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => null);
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [dated("a", "2026-11-02"), dated("b", "2026-11-01")] } as never });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(openNote).toHaveBeenCalledWith("b");
  });

  it("else opens the note changed most recently, never a hidden one", async () => {
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => null);
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [dated("a", "2026-11-02"), dated("b", "2026-11-01"), { ...dated("h", "2026-11-09"), hidden: true }] } as never });
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(openNote).toHaveBeenCalledWith("a");
  });

  // A board's id is no note, and a note made elsewhere is not in a cached bootstrap yet.
  it("keeps a selection whose id is not among the loaded notes (a board, a note not loaded yet)", async () => {
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => "today");
    setAppState({ bootstrapped: true, membershipGated: false, selectedId: "board-or-new-note", data: { ...noWorkspaceData, nodes: [note("a")] } as never } as never);
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    await act(async () => {});
    expect(openDailyNote).not.toHaveBeenCalled();
    expect(openNote).not.toHaveBeenCalled();
  });

  it("keeps a selection that exists", () => {
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => "today");
    setAppState({ bootstrapped: true, membershipGated: false, selectedId: "a", data: { ...noWorkspaceData, nodes: [note("a")] } as never } as never);
    renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    expect(openDailyNote).not.toHaveBeenCalled();
    expect(openNote).not.toHaveBeenCalled();
  });
});

// The workspace stays behind the boot splash until the launch has moved (BuilderWorkspace): `landed` is false only
// while the landing still has a move to make, and turns true in the same step as that move.
describe("useLandingNote reports when the launch has landed", () => {
  it("is not landed while the data, the membership check or today's note are on their way, then lands with the note", async () => {
    let arrive: (id: string | null) => void = () => {};
    const openDailyNote = vi.fn(() => new Promise<string | null>((done) => { arrive = done; }));
    setAppState({ bootstrapped: true, membershipGated: true, data: { ...noWorkspaceData, nodes: [note("a")] } as never });
    const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote: vi.fn(), openDailyNote }));
    expect(result.current.landed).toBe(false);
    await act(async () => setAppState({ membershipGated: false }));
    expect(openDailyNote).toHaveBeenCalled();
    expect(result.current.landed).toBe(false);
    expect(ui.setOverviewMobileTab).not.toHaveBeenCalled();
    await act(async () => arrive("today"));
    expect(ui.setOverviewMobileTab).toHaveBeenCalledWith("edit");
    expect(result.current.landed).toBe(true);
  });

  // A half-working network can hold today's note for minutes: the cover gives up waiting, and the note still
  // opens when it arrives if nothing else was opened meanwhile.
  it("lands after the cover's limit when today's note does not come back, and still opens it later", async () => {
    const LANDING_COVER_MAX_MS = 1000; // useLandingNote's limit
    vi.useFakeTimers();
    try {
      let arrive: (id: string | null) => void = () => {};
      const openDailyNote = vi.fn(() => new Promise<string | null>((done) => { arrive = done; }));
      setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [note("a")] } as never });
      const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote: vi.fn(), openDailyNote }));
      await act(async () => {}); // the backend says the database waits for nothing: today's note is asked for
      expect(openDailyNote).toHaveBeenCalled();
      expect(result.current.landed).toBe(false);
      act(() => { vi.advanceTimersByTime(LANDING_COVER_MAX_MS - 1); });
      expect(result.current.landed).toBe(false);
      act(() => { vi.advanceTimersByTime(1); });
      expect(result.current.landed).toBe(true);
      expect(ui.setOverviewMobileTab).not.toHaveBeenCalled();
      await act(async () => arrive("today"));
      expect(ui.setOverviewMobileTab).toHaveBeenCalledWith("edit");
    } finally { vi.useRealTimers(); }
  });

  it("lands without an unhandled rejection when starting today's note fails", async () => {
    const openDailyNote = vi.fn(() => Promise.reject(new Error("offline")));
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [note("a")] } as never });
    const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote: vi.fn(), openDailyNote }));
    await act(async () => {});
    expect(result.current.landed).toBe(true);
  });

  it("is landed from the first render on a link that names its note or place", () => {
    const openDailyNote = vi.fn(async () => null);
    const forNote = renderHook(() => useLandingNote({ initialLocation: { view: "notes", nodeId: "a", lens: "editor" } as never, ui, openNote: vi.fn(), openDailyNote }));
    expect(forNote.result.current.landed).toBe(true);
    const forPlace = renderHook(() => useLandingNote({ initialLocation: { view: "tasks", nodeId: null, lens: "editor" } as never, ui, openNote: vi.fn(), openDailyNote }));
    expect(forPlace.result.current.landed).toBe(true);
  });

  it("lands on an empty workspace: there is nothing to open", () => {
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [] } });
    const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote: vi.fn(), openDailyNote: vi.fn(async () => null) }));
    expect(result.current.landed).toBe(true);
  });
});

// 「上次離開的地方」 (the default) never starts today's note.
describe("useLandingNote resuming where the person left off", () => {
  const dated = (id: string, updated_at: string) => ({ ...note(id), updated_at });
  const land = (saved: string | null) => {
    preference = "resume";
    vi.spyOn(prefs, "getPref").mockImplementation((pref) => pref === prefs.PREFS.lastLocation ? saved : null);
    const openNote = vi.fn(); const openDailyNote = vi.fn(async () => "today");
    setAppState({ bootstrapped: true, membershipGated: false, data: { ...noWorkspaceData, nodes: [dated("a", "2026-11-02"), dated("b", "2026-11-01")] } as never });
    const { result } = renderHook(() => useLandingNote({ initialLocation: loc, ui, openNote, openDailyNote }));
    return { openNote, openDailyNote, result };
  };

  it.each([["nothing was left open", null], ["the last note is gone (deleted, trashed, no longer readable)", "?node=gone"], ["only the notes list was left", "?view=notes"]])(
    "opens the note changed most recently when %s", async (_why, saved) => {
      const { openNote, openDailyNote, result } = land(saved);
      await act(async () => {});
      expect(openNote).toHaveBeenCalledWith("a");
      expect(openDailyNote).not.toHaveBeenCalled();
      expect(result.current.landed).toBe(true);
    });
});
