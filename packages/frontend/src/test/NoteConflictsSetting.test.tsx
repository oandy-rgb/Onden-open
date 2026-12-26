// Settings › 資料與備份 › 有兩個版本的筆記 (settings/NoteConflictsSetting.tsx, lib/data/noteConflicts.ts): listed only while the server says a note has two versions;
// 「比較」 opens the same screen as the line above the note. No id, code or JSON reaches the screen.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("../lib/data/reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, workspace: { ...real.reads.workspace, noteConflicts: mocks.list } } };
});
vi.mock("../components/noteConflicts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../components/noteConflicts")>()), NoteConflictDialog: ({ noteId }: { noteId: string }) => <div role="dialog" data-note={noteId}>compare screen</div> }));

import { NoteConflictsSetting } from "../settings/NoteConflictsSetting";
import { noteConflicts } from "../lib/data";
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

  it("lists each note by its title and what differs, opens it, and opens the compare screen for it", async () => {
    mocks.list.mockResolvedValue([{ note_id: NOTE, title: "Plan", parts: ["text", "title"] }]);
    const openNote = vi.fn();
    const user = userEvent.setup();
    render(<NoteConflictsSetting ctx={ctx(openNote)} />);
    expect(await screen.findByText("Plan")).toBeTruthy();
    expect(screen.getByText("Differs in: the note's text, the title")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NOTE);
    await user.click(screen.getByRole("button", { name: "Open note" }));
    expect(openNote).toHaveBeenCalledWith(NOTE);
    await user.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByRole("dialog").getAttribute("data-note")).toBe(NOTE);
  });

  it("writes out each attribute that differs: its name and both values, never an id", async () => {
    mocks.list.mockResolvedValue([{ note_id: NOTE, title: "Plan", parts: ["other"], fields: [
      { name: "stage", shown: "done", others: ["draft"] }, { name: "owner", shown: "", others: [NOTE] }] }]);
    render(<NoteConflictsSetting ctx={ctx()} />);
    expect(await screen.findByText("stage: kept as “done”, other “draft”")).toBeTruthy();
    expect(screen.getByText("owner: kept as “(no value)”, other “another note”")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NOTE);
  });
});
