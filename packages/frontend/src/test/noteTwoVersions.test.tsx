// The line above a note with two versions and its compare screen (components/noteConflicts over lib/data noteConflicts): nothing drawn or asked for
// without the mark; the mark kept on the device; the choices sent with the view that was shown, unsent typing saved first; who may only read gets no
// choice; offline says why. No id, code or JSON reaches the screen.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteConflictView } from "@onden/contract";

const mocks = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn(), flush: vi.fn(), order: [] as string[], online: true, sync: vi.fn() }));
vi.mock("../lib/data/reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, workspace: { ...real.reads.workspace, noteConflict: mocks.read } } };
});
vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/onlineWrite")>()), sendWrite: mocks.send }));
vi.mock("../lib/data/draftActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/draftActions")>()), flushPendingSave: mocks.flush }));
vi.mock("../lib/data/syncEngine", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/syncEngine")>()), syncForChange: mocks.sync }));
vi.mock("../lib/data/writeQueue", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/writeQueue")>()), hasPendingWrite: async () => false }));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), useOnline: () => mocks.online }));
vi.mock("../components/compare", () => ({ TextCompare: ({ before, after }: { before: string; after: string }) => <pre>{before}|{after}</pre> }));

import { NoteTwoVersions } from "../components/noteConflicts";
import { takeNoteConflictMarks } from "../lib/data/noteConflictMarks";
import { ApiError } from "../lib/api";
import { clearModuleState } from "../lib/moduleState";
import { bindAccountStorage } from "../lib/accountStorage";

const NOTE = "0b7e6a52-6f0e-4d6a-9c55-2f4e1c1a9b10";
const view = (over: Partial<NoteConflictView> = {}): NoteConflictView => ({
  note_id: NOTE, token: "t1", parts: ["text"], can_resolve: true, current: { title: "Plan", text: "mine" },
  versions: [{ id: "v1", title: null, text: "theirs", drops: [] }], keep_drops: [], both_drops: [], ...over,
});
const open = async () => {
  const user = userEvent.setup();
  render(<NoteTwoVersions nodeId={NOTE} />);
  await user.click(screen.getByRole("button", { name: "Compare" }));
  return user;
};

describe("a note with two versions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.order.length = 0;
    mocks.online = true;
    mocks.flush.mockImplementation(async () => { mocks.order.push("flush"); return true; });
    mocks.read.mockImplementation(async () => { mocks.order.push("read"); return view(); });
    mocks.send.mockImplementation(async () => { mocks.order.push("send"); return { resolved: true, undo_event_id: null }; });
    takeNoteConflictMarks([]);
  });

  it("draws nothing and asks for nothing without the mark", () => {
    const { container } = render(<NoteTwoVersions nodeId={NOTE} />);
    expect(container.textContent).toBe("");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("an answer of an older server (no list) keeps the mark", () => {
    takeNoteConflictMarks([NOTE]);
    render(<NoteTwoVersions nodeId={NOTE} />);
    act(() => takeNoteConflictMarks(undefined));
    expect(screen.getByText("This note has two versions.")).toBeTruthy();
    act(() => takeNoteConflictMarks([]));
    expect(screen.queryByText("This note has two versions.")).toBeNull();
  });

  it("losing the workspace takes the stored list with it, not only the one in memory", async () => {
    bindAccountStorage("person", "http://onden.test"); // the list is stored under the signed-in account
    takeNoteConflictMarks([NOTE]);
    await clearModuleState("workspace");
    const { container } = render(<NoteTwoVersions nodeId={NOTE} />);
    expect(container.textContent).toBe("");
  });

  it.each([
    ["Keep this one", "keep"], ["Use the other one", { use: "v1" }], ["Keep the words of both", "both"],
  ])("%s: what is typed is saved first, then the choice is sent with the view that was shown", async (button, choice) => {
    takeNoteConflictMarks([NOTE]);
    const user = await open();
    await user.click(await screen.findByRole("button", { name: button }));
    await waitFor(() => expect(mocks.sync).toHaveBeenCalled());
    expect(mocks.order).toEqual(["flush", "read", "flush", "send"]);
    expect(mocks.send).toHaveBeenCalledWith("POST", `/api/sync/conflicts/${NOTE}/resolve`, { token: "t1", choice }, expect.any(String));
    expect(document.body.textContent).not.toContain(NOTE);
  });

  it("typed text that cannot be saved: nothing is chosen, and it says why", async () => {
    takeNoteConflictMarks([NOTE]);
    const user = await open();
    const keep = await screen.findByRole("button", { name: "Keep this one" });
    mocks.flush.mockResolvedValue(false);
    await user.click(keep);
    expect(await screen.findByText("Your latest text has not reached the server yet. Try again in a moment.")).toBeTruthy();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("the versions changed while looking: nothing is lost, the new view is read and shown", async () => {
    takeNoteConflictMarks([NOTE]);
    const user = await open();
    const keep = await screen.findByRole("button", { name: "Keep this one" });
    mocks.send.mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "conflict_changed" })));
    mocks.read.mockResolvedValue(view({ token: "t2", versions: [{ id: "v1", title: null, text: "theirs", drops: [] }, { id: "v2", title: null, text: "a third", drops: [] }] }));
    await user.click(keep);
    expect(await screen.findByText("The note changed while you were looking. Look again, then choose.")).toBeTruthy();
    expect(screen.getByText("Version 2")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep this one" }));
    expect(mocks.send).toHaveBeenLastCalledWith("POST", expect.any(String), { token: "t2", choice: "keep" }, expect.any(String));
    expect(document.body.textContent).not.toMatch(/conflict_changed|409/);
  });

  it("who may only read sees the difference and no choice", async () => {
    takeNoteConflictMarks([NOTE]);
    mocks.read.mockResolvedValue(view({ can_resolve: false }));
    await open();
    expect(await screen.findByText("You can read this note but not change it, so you cannot choose.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep this one" })).toBeNull();
  });

  it("offline: the mark stays, and the screen says why nothing can be done", async () => {
    takeNoteConflictMarks([NOTE]);
    mocks.online = false;
    await open();
    expect(await screen.findByText("Connect to the server to compare and choose.")).toBeTruthy();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(screen.getByText("This note has two versions.")).toBeTruthy();
  });

  it("says which paragraphs taking the other version would drop, before it is chosen", async () => {
    mocks.read.mockResolvedValue(view({ versions: [{ id: "v1", title: null, text: "theirs", drops: ["Typed here.", "Also here."] }] }));
    takeNoteConflictMarks([NOTE]);
    await open();
    expect(await screen.findByText("Using the other version removes these paragraphs:")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Typed here.", "Also here."]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("says what keeping this one and keeping both would leave out", async () => {
    mocks.read.mockResolvedValue(view({ keep_drops: ["Theirs only."], both_drops: ["stage: s2"] }));
    takeNoteConflictMarks([NOTE]);
    await open();
    expect(await screen.findByText("Keeping this one leaves out these paragraphs:")).toBeTruthy();
    expect(screen.getByText("Keeping the words of both leaves out these paragraphs:")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Theirs only.", "stage: s2"]);
  });

  it("writes out each attribute that differs: its name and both values, never an id", async () => {
    mocks.read.mockResolvedValue(view({ parts: ["other"], versions: [], fields: [
      { name: "stage", shown: "done", others: ["draft"] }, { name: "owner", shown: "", others: [NOTE] }] }));
    takeNoteConflictMarks([NOTE]);
    await open();
    expect(await screen.findByText("stage: kept as “done”, other “draft”")).toBeTruthy();
    expect(screen.getByText("owner: kept as “(no value)”, other “another note”")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NOTE);
  });

  it("a refused keep says why in plain words, stays open, and a retry sends the same key", async () => {
    takeNoteConflictMarks([NOTE]);
    mocks.send.mockRejectedValueOnce(new ApiError(503, JSON.stringify({ error: "sync_unit_in_conflict" }))).mockResolvedValueOnce({ resolved: true, undo_event_id: null });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Keep this one" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).not.toMatch(/sync_unit_in_conflict|\{|503/);
    await user.click(screen.getByRole("button", { name: "Keep this one" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send.mock.calls[1]![3]).toBe(mocks.send.mock.calls[0]![3]);
  });
});
