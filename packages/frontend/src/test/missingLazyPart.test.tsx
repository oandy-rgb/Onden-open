// A part of the boot shell that loads on use (the device notices' wording, the open ⋯ of a note) may not be on this
// device yet: offline before the warm-up fetched it. Missing, it must leave the rest of the app where it is, not hand
// the failure to the app-wide error screen.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { missing } = vi.hoisted(() => ({
  missing: () => ({ get default(): never { throw new TypeError("Failed to fetch dynamically imported module: https://x/_astro/Part.abc123.js"); } }),
}));
vi.mock("../components/DeviceNoticesShown", missing);
vi.mock("../components/NoteActionsMenu", missing);

import AppErrorBoundary from "../components/AppErrorBoundary";
import OptionalPartBoundary from "../components/OptionalPartBoundary";
import DeviceNotices from "../components/DeviceNotices";
import NoteActions from "../components/NoteActions";
import { resetAppState, useAppSelector } from "../lib/appStore";
import { noteActionList, noteActionView } from "../lib/data";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

function Toasts() {
  const toasts = useAppSelector((s) => s.toasts);
  return <ul>{toasts.map((toast) => <li key={toast.id} data-testid="toast">{toast.message}</li>)}</ul>;
}

// (the ⋯ loads them beside its own file)
beforeAll(loadNoteFunctionModules);
afterEach(() => { cleanup(); resetAppState(); vi.restoreAllMocks(); });

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

describe("a lazily loaded shell part that is not on this device", () => {
  it("device notices: nothing is shown in their place, and the workspace beside them stays", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetAppState({ localCopy: "none" });
    render(<AppErrorBoundary><main>workspace</main><DeviceNotices /></AppErrorBoundary>);
    await settle();
    expect(screen.getByText("workspace")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the ⋯ menu: it closes and says why, and the note beside it stays", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const note = { id: "n1", node_type: "content", parent_id: null, markdown: "" } as const;
    const actions = noteActionView(noteActionList(note, { canEdit: true, online: false, hasVersions: false, commands: [] }));
    const none = () => {};
    render(
      <AppErrorBoundary>
        <main>note text</main>
        <NoteActions actions={actions} onDuplicate={none} onExport={none} onDelete={none} />
        <Toasts />
      </AppErrorBoundary>,
    );
    fireEvent.click(screen.getByTitle("More actions"));
    await settle();
    expect(screen.getByText("note text")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTitle("More actions").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByTestId("toast").map((el) => el.textContent)).toEqual([
      "This part of Onden is not on this device yet. Reconnect, then reload. Your notes are safe.",
    ]);
  });

  it("a bug in the part is not \"missing\": it still reaches the boundary outside", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onMissing = vi.fn();
    function Broken(): never { throw new Error("broken render"); }
    render(<AppErrorBoundary><OptionalPartBoundary part="test" onMissing={onMissing}><Broken /></OptionalPartBoundary></AppErrorBoundary>);
    expect(screen.getByRole("alert").textContent).toContain("Something went wrong");
    expect(onMissing).not.toHaveBeenCalled();
  });
});
