// 「最近刪除」's block of later changes from another device (components/history/WorkspaceHistoryRescues.tsx; backend services/noteRescues.ts): what a row says,
// in words only, the two actions every row has, and an action another part of the app adds attaching to the rows that offer it (lib/history/rescueActions.ts;
// the day note's 「放回那天的日記」 is the next one).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import WorkspaceHistoryRescues from "../components/history/WorkspaceHistoryRescues";
import { addRescueAction } from "../lib/history";
import { noteRescues } from "../lib/data/noteRescues";
import type { RescueRow } from "@onden/contract";

vi.mock("../lib/data/noteRescues", () => ({ noteRescues: { list: vi.fn(), save: vi.fn(async () => "new"), dismiss: vi.fn(async () => undefined) } }));

const ROW: RescueRow = {
  id: "e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5", title: "Mid-term draft", deleted_at: "2026-12-07T09:00:00Z",
  items: [{ kind: "title", title: "Mid-term draft" }, { kind: "body", preview: "A paragraph added offline" }, { kind: "other", count: 2 }],
  with: [{ kind: "tag", count: 2 }, { kind: "card", count: 1 }],
};
const OTHER: RescueRow = { ...ROW, id: "f6f6f6f6-0000-4f6f-8f6f-f6f6f6f6f6f6", title: null, items: [{ kind: "body", preview: "Just text" }], with: [] };

afterEach(() => vi.mocked(noteRescues.list).mockReset());

describe("the rescue block of 「最近刪除」", () => {
  it("says what each row brings back in words, with no id, and offers 「存成新筆記」 and 「不要了」", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([ROW]);
    const { container } = render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    const row = (await screen.findByText("New title: Mid-term draft")).closest("li")!;
    expect(within(row).getByText("Text: A paragraph added offline")).toBeTruthy();
    expect(within(row).getByText("2 other changes")).toBeTruthy();
    expect(within(row).getByText("With 2 tags, 1 places on a board")).toBeTruthy();
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Save as a new note", "Let go"]);
    expect(container.textContent).not.toContain(ROW.id);
  });

  it("nothing shows when nothing is to rescue", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([]);
    const { container } = render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    await waitFor(() => expect(noteRescues.list).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("a list that cannot be read says so with a retry, and is not the empty block; the retry reads it again", async () => {
    vi.mocked(noteRescues.list).mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([ROW]);
    const { container } = render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    expect(await screen.findByText(/Couldn't load the later changes\./), "the failure is said").toBeTruthy();
    expect(container.textContent, "no raw error text").not.toContain("boom");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("New title: Mid-term draft")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load the later changes\./)).toBeNull();
  });

  it("negative control: a list that loads empty shows no error", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([]);
    const { container } = render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    await waitFor(() => expect(noteRescues.list).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("「存成新筆記」 sends the default title in the person's language (translated, not a backend wording)", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([OTHER]);
    render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save as a new note" }));
    await waitFor(() => expect(noteRescues.save).toHaveBeenCalledWith(OTHER.id, "Rescued content"));
    await waitFor(() => expect(noteRescues.list).toHaveBeenCalledTimes(2)); // the list is read again after the action; let it settle before the reset
  });

  it("「不要了」 sets the row aside, says so, and reads the list again", async () => {
    vi.mocked(noteRescues.list).mockResolvedValueOnce([ROW]).mockResolvedValueOnce([]);
    const onNotice = vi.fn();
    render(<WorkspaceHistoryRescues online onNotice={onNotice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Let go" }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("Let the changes go"));
    expect(noteRescues.dismiss).toHaveBeenCalledWith(ROW.id);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Let go" })).toBeNull());
  });

  it("an action another part adds attaches to the rows it offers, after the two, and does what it says; taken away, it is gone", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([ROW, OTHER]);
    const run = vi.fn(async () => "Put back");
    const off = addRescueAction({ id: "back-to-day", label: () => "Put back in that day's note", offers: (r) => r.title !== null, run });
    try {
      render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
      const rows = await screen.findAllByRole("listitem");
      expect(within(rows[0]!).getAllByRole("button").map((b) => b.textContent)).toEqual(["Save as a new note", "Let go", "Put back in that day's note"]);
      expect(within(rows[1]!).getAllByRole("button").map((b) => b.textContent), "a row it does not offer").toEqual(["Save as a new note", "Let go"]);
      fireEvent.click(within(rows[0]!).getByRole("button", { name: "Put back in that day's note" }));
      await waitFor(() => expect(run).toHaveBeenCalledWith(ROW, expect.anything()));
    } finally { off(); cleanup(); }
    vi.mocked(noteRescues.list).mockResolvedValue([ROW]);
    render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Let go" }).length).toBeGreaterThan(0));
    expect(screen.queryAllByRole("button", { name: "Put back in that day's note" })).toEqual([]);
  });
});
