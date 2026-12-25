// Settings › 資料與備份 › 有兩個版本的筆記 (settings/NoteConflictsSetting.tsx, lib/data/noteConflicts.ts): listed only while the server says a note has two versions;
// keeping one is the person's write (same key on a retry), and the list is read again whatever the answer. No id, code or JSON reaches the screen.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), send: vi.fn() }));
vi.mock("../lib/data/reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, workspace: { ...real.reads.workspace, noteConflicts: mocks.list } } };
});
vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/onlineWrite")>()), sendWrite: mocks.send }));

import { NoteConflictsSetting } from "../settings/NoteConflictsSetting";
import { noteConflicts } from "../lib/data";
import { ApiError } from "../lib/api";
import type { SettingContext } from "../lib/settingsTypes";

const NOTE = "0b7e6a52-6f0e-4d6a-9c55-2f4e1c1a9b10";
const ctx = (openNote = vi.fn()): SettingContext => ({ online: true, onClose: () => {}, openNote } as unknown as SettingContext);

describe("notes with two versions", () => {
  // the list is module state: start every case from an empty answer
  beforeEach(async () => { mocks.list.mockResolvedValueOnce([]); await noteConflicts.refresh(); vi.clearAllMocks(); });

  it("draws nothing while no note has two versions", async () => {
    mocks.list.mockResolvedValue([]);
    const { container } = render(<NoteConflictsSetting ctx={ctx()} />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("lists each note by its title and what differs, opens it, and keeps the version shown here; then reads the list again", async () => {
    mocks.list.mockResolvedValueOnce([{ note_id: NOTE, title: "Plan", parts: ["text", "title"], shown: "listed-mark" }]).mockResolvedValueOnce([]);
    mocks.send.mockResolvedValue({ kept: 2 });
    const openNote = vi.fn();
    const user = userEvent.setup();
    render(<NoteConflictsSetting ctx={ctx(openNote)} />);
    expect(await screen.findByText("Plan")).toBeTruthy();
    expect(screen.getByText("Differs in: the note's text, the title")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NOTE);
    await user.click(screen.getByRole("button", { name: "Open note" }));
    expect(openNote).toHaveBeenCalledWith(NOTE);
    await user.click(screen.getByRole("button", { name: "Keep this version" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Kept the version shown here of “Plan”.");
    expect(mocks.send).toHaveBeenCalledWith("POST", `/api/sync/conflicts/${NOTE}/keep-shown`, { shown: "listed-mark" }, expect.any(String));
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("writes out each attribute that differs: its name and both values, never an id", async () => {
    mocks.list.mockResolvedValue([{ note_id: NOTE, title: "Plan", parts: ["other"], fields: [
      { name: "stage", shown: "done", others: ["draft"] }, { name: "owner", shown: "", others: [NOTE] }] }]);
    render(<NoteConflictsSetting ctx={ctx()} />);
    expect(await screen.findByText("stage: kept as “done”, other “draft”")).toBeTruthy();
    expect(screen.getByText("owner: kept as “(no value)”, other “another note”")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NOTE);
  });

  it("a refused keep says why in plain words, keeps the note listed, and a retry sends the same key", async () => {
    mocks.list.mockResolvedValue([{ note_id: NOTE, title: "", parts: ["place"] }]);
    mocks.send.mockRejectedValueOnce(new ApiError(503, JSON.stringify({ error: "sync_unit_in_conflict" }))).mockResolvedValueOnce({ kept: 1 });
    const user = userEvent.setup();
    render(<NoteConflictsSetting ctx={ctx()} />);
    expect(await screen.findByText("Untitled")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep this version" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).not.toMatch(/sync_unit_in_conflict|\{|503/);
    expect(screen.getByText("Untitled")).toBeTruthy();
    await act(async () => { await user.click(screen.getByRole("button", { name: "Keep this version" })); });
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send.mock.calls[1]![3]).toBe(mocks.send.mock.calls[0]![3]);
  });
});
