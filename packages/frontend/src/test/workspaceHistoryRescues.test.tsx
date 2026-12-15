// 「最近刪除」's block of later changes from another device (components/history/WorkspaceHistoryRescues.tsx; backend services/noteRescues.ts): what a row says,
// in words only, the two actions every row has, and 「放回 <那一天> 的日記」 on a row that is one of the person's day notes (lib/history/rescueActions.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import WorkspaceHistoryRescues from "../components/history/WorkspaceHistoryRescues";
import { noteRescues } from "../lib/data/noteRescues";
import { ApiError } from "../lib/api";
import { dayIdLabel } from "../lib/timeLabels";
import type { RescueRow } from "@onden/contract";

vi.mock("../lib/data/noteRescues", () => ({ noteRescues: { list: vi.fn(), save: vi.fn(async () => "new"), dismiss: vi.fn(async () => undefined), putBackIntoDay: vi.fn(async () => undefined) } }));

const ROW: RescueRow = {
  id: "e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5", title: "Mid-term draft", deleted_at: "2026-12-07T09:00:00Z",
  items: [{ kind: "title", title: "Mid-term draft" }, { kind: "body", preview: "A paragraph added offline" }, { kind: "other", count: 2 }],
  with: [{ kind: "tag", count: 2 }, { kind: "card", count: 1 }], day: null,
};
const OTHER: RescueRow = { ...ROW, id: "f6f6f6f6-0000-4f6f-8f6f-f6f6f6f6f6f6", title: null, items: [{ kind: "body", preview: "Just text" }], with: [] };
/** A day's journal note another device wrote in, offline, after this one deleted it for good: the server names its day. */
const DAY_ROW: RescueRow = {
  id: "a7a7a7a7-0000-5a7a-8a7a-a7a7a7a7a7a7", title: "2026-12-03", deleted_at: "2026-12-07T09:00:00Z", day: "2026-12-03",
  items: [{ kind: "title", title: "2026-12-03" }, { kind: "body", preview: "Offline lines" }], with: [{ kind: "tag", count: 1 }],
};
const DAY_SHOWN = dayIdLabel("2026-12-03");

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

  // The screen half of permanent-delete redesign §6.4's fixed case (one device deleted a day note for good, another, offline, opened the same day and wrote;
  // the owner's question 8 丙): the row of that day offers 「放回 <那一天> 的日記」 first, the button names only the row, and after it the row shows only what
  // stayed on the list (the tag that hung on the note), without the button.
  it("a row of one of the person's days offers 「放回那天的日記」 first; pressed, it puts the row back, says so, and the row keeps only what stayed", async () => {
    vi.mocked(noteRescues.list).mockResolvedValueOnce([DAY_ROW, OTHER]).mockResolvedValueOnce([{ ...DAY_ROW, title: null, day: null, items: [] }, OTHER]);
    const onNotice = vi.fn();
    render(<WorkspaceHistoryRescues online onNotice={onNotice} />);
    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[0]!).getAllByRole("button").map((b) => b.textContent), "the day's row: the day's journal first").toEqual([`Put back into ${DAY_SHOWN}'s journal`, "Save as a new note", "Let go"]);
    expect(within(rows[1]!).getAllByRole("button").map((b) => b.textContent), "a row that is no day's journal does not offer it").toEqual(["Save as a new note", "Let go"]);
    fireEvent.click(within(rows[0]!).getByRole("button", { name: `Put back into ${DAY_SHOWN}'s journal` }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(`The lines are back in ${DAY_SHOWN}'s journal`));
    expect(noteRescues.putBackIntoDay).toHaveBeenCalledWith(DAY_ROW.id);
    await waitFor(() => expect(screen.queryByRole("button", { name: `Put back into ${DAY_SHOWN}'s journal` })).toBeNull());
    const after = screen.getAllByRole("listitem")[0]!;
    expect(after.textContent, "the lines left the row").not.toContain("Offline lines");
    expect(within(after).getByText("With 1 tags"), "the tag that hung on the note stays").toBeTruthy();
    expect(within(after).getAllByRole("button").map((b) => b.textContent)).toEqual(["Save as a new note", "Let go"]);
  });

  it("a put-back the server refuses says why in words on its row, and keeps the row and its button", async () => {
    vi.mocked(noteRescues.list).mockResolvedValue([DAY_ROW]);
    vi.mocked(noteRescues.putBackIntoDay).mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "no_day_note" })));
    render(<WorkspaceHistoryRescues online onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: `Put back into ${DAY_SHOWN}'s journal` }));
    expect((await screen.findByRole("alert")).textContent).toBe("There's no journal note for that day, and the journal is turned off, so the lines weren't put back.");
    expect(screen.getByRole("button", { name: `Put back into ${DAY_SHOWN}'s journal` })).toBeTruthy();
    expect(document.body.textContent, "no code on the screen").not.toContain("no_day_note");
  });
});
