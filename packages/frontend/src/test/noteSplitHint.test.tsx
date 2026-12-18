// 「這則筆記很大」: the hint shows from NOTE_SPLIT_SUGGEST_CHARS on, never below, never once 「不再提醒這則」 is on the
// note (an attribute, so every device stops asking); that button writes the note's mark.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NOTE_SPLIT_SUGGEST_CHARS, SPLIT_HINT_OFF_ATTR } from "@onden/markdown/note-split";

const hide = vi.hoisted(() => vi.fn());
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  noteMarkActions: { hideSplitHint: hide },
}));

import NoteSplitHint from "../components/NoteSplitHint";
import { setLocalePref } from "../lib/i18n";

const node = { id: "n1", title: "書籤", attrs: {} as Record<string, string> };

beforeEach(() => { hide.mockReset(); setLocalePref("en"); });

describe("NoteSplitHint", () => {
  it("shows from the threshold on, with the size written short", () => {
    render(<NoteSplitHint node={node} size={590_000} />);
    expect(screen.getByRole("note").textContent).toContain("590K");
    expect(screen.getByText("Split…")).toBeTruthy();
  });

  it("shows at exactly the threshold", () => {
    const at = render(<NoteSplitHint node={node} size={NOTE_SPLIT_SUGGEST_CHARS} />);
    expect(at.container.textContent).not.toBe("");
  });

  it("negative control: below the threshold, or turned off for the note, nothing is shown", () => {
    const below = render(<NoteSplitHint node={node} size={NOTE_SPLIT_SUGGEST_CHARS - 1} />);
    expect(below.container.textContent).toBe("");
    below.unmount();
    const off = render(<NoteSplitHint node={{ ...node, attrs: { [SPLIT_HINT_OFF_ATTR]: "true" } }} size={900_000} />);
    expect(off.container.textContent).toBe("");
  });

  it("「不再提醒這則」 marks the note itself", () => {
    render(<NoteSplitHint node={node} size={300_000} />);
    fireEvent.click(screen.getByText("Don't remind me for this note"));
    expect(hide).toHaveBeenCalledWith("n1");
  });
});
