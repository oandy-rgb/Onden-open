// A page older than the server (lib/protocolGate "page_old") holds every sync and write until it reloads. The workspace
// check card used to keep "check again", which can never end it (every check is held), and showed the held checks'
// "check your connection".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import MembershipGate from "../components/MembershipGate";
import { noteRefusedAsTooOld, resetProtocolGate } from "../lib/protocolGate";
import { chunkReloadPage, resetChunkReloadForTests, setBeforeChunkReload } from "../lib/lazyWithReload";
import { resetAppState } from "../lib/appStore";

let reload: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetAppState({ online: false });
  resetChunkReloadForTests();
  reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
});
afterEach(() => { cleanup(); resetProtocolGate(); reload.mockRestore(); resetChunkReloadForTests(); });

describe("a page older than the server", () => {
  it("the workspace check card offers the reload instead of a check that is always held", async () => {
    vi.useFakeTimers();
    try {
      render(<MembershipGate onRetry={vi.fn(async () => ({ ok: false }))} />);
      expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
      act(() => { noteRefusedAsTooOld(); });
      // Its held checks keep failing behind it; "check your connection" would send the person the wrong way.
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.querySelector(".app-boot-spinner")).toBeNull();
    } finally { vi.useRealTimers(); }
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload page" })); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the card's reload stays put and says why when text lives only in memory", async () => {
    setBeforeChunkReload(async () => ({ kind: "memory-only", notes: [{ title: "A", text: "words" }] }));
    act(() => { noteRefusedAsTooOld(); });
    render(<MembershipGate onRetry={vi.fn(async () => ({ ok: false }))} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload page" })); });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("can't reload");
  });
});
