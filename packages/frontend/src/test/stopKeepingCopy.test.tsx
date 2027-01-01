// "Use the server only" on a browser that keeps its own copy (settings/StopKeepingCopy.tsx): the copy is erased only after the check, the password and the
// server's "removed"; anything unsent, an attachment not copied, a server that does not answer or a wrong password leaves everything as it was.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ heldHere: vi.fn(), check: vi.fn(), remove: vi.fn(), erase: vi.fn(), leaveFor: vi.fn(), reload: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  letGo: { heldHere: mocks.heldHere, check: mocks.check, remove: mocks.remove },
}));
// a rarer code's sentence is loaded only when asked for (lib/serverErrors.ts ensureWordingFor): the suite's setup loads them all, so the module is stood in
const wording = vi.hoisted(() => ({ loaded: new Set<unknown>() }));
vi.mock("../lib/serverErrors", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/serverErrors")>();
  return {
    ...real,
    ensureWordingFor: async (code: unknown) => { wording.loaded.add(code); },
    serverErrorMessage: (code: string | undefined, detail: string | undefined) => (code === "peer_hub_restored" && !wording.loaded.has(code) ? "Something went wrong on the server." : real.serverErrorMessage(code, detail)),
  };
});
vi.mock("../lib/copyEraser", () => ({ eraseThisBrowserCopy: mocks.erase }));
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), reloadPage: mocks.reload }));
vi.mock("../lib/pageUrl", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/pageUrl")>()), leaveFor: mocks.leaveFor }));

import StopKeepingDialog, { StopKeepingCopy } from "../settings/StopKeepingCopy";
import { useStopKeepingRequest } from "../lib/stopKeepingRequest";
import { ApiError } from "../lib/api";
import { declareHost } from "../lib/hostCapabilities";
import { hubSyncSentence } from "../lib/peerStatus";

const HUB = "https://onden.example.ts.net";
const nothingLeft = { unsent: 0, versions: 0, attachments: 0, differing: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.heldHere.mockResolvedValue(0);
  mocks.check.mockResolvedValue({ state: "ready" });
  mocks.remove.mockResolvedValue({ state: "removed" });
  mocks.erase.mockResolvedValue(undefined);
});

/** The page: the settings row, which may go, and the dialog the shell shows (components/workspace/WorkspaceOverlays.tsx). */
function Screen({ row }: { row: boolean }) {
  const asked = useStopKeepingRequest();
  return <>{row && <StopKeepingCopy hubUrl={HUB} />}{asked.hubUrl !== null && <StopKeepingDialog hubUrl={asked.hubUrl} onClose={asked.close} />}</>;
}

async function open() {
  const user = userEvent.setup();
  render(<Screen row />);
  await user.click(screen.getByRole("button", { name: "Use the server only…" }));
  return user;
}
async function typeAndErase(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Your password of your server"), "secret");
  await user.click(screen.getByRole("button", { name: "Erase this copy" }));
}

describe("stop keeping a copy here", () => {
  it("checks, asks for the password, removes, erases and goes to the server's page", async () => {
    await typeAndErase(await open());
    await vi.waitFor(() => expect(mocks.leaveFor).toHaveBeenCalledWith(HUB));
    expect(mocks.remove).toHaveBeenCalledWith("secret");
    expect(mocks.erase).toHaveBeenCalledOnce();
  });

  it.each([
    ["unsent changes", { state: "left", left: { ...nothingLeft, unsent: 2 } }, "2 changes have not reached your server yet."],
    ["an attachment not copied", { state: "left", left: { ...nothingLeft, attachments: 1 } }, "1 attachment has not been copied yet."],
    ["a server that does not answer", { state: "refused", code: "peer_unreachable" }, "Your server could not be reached, so nothing was erased. This device goes on working."],
  ])("%s: says so and offers no way to erase", async (_name, answer, sentence) => {
    mocks.check.mockResolvedValue(answer);
    await open();
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Erase this copy" })).toBeNull();
    expect(mocks.erase).not.toHaveBeenCalled();
  });

  it("text this page still holds stops it before the server is asked", async () => {
    mocks.heldHere.mockResolvedValue(1);
    await open();
    expect(await screen.findByText("This page still holds text that was not saved or was refused. Save or remove it first.")).toBeTruthy();
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.erase).not.toHaveBeenCalled();
  });

  it("a device the server no longer lists, with text written since: says what happened, never that the person should sign in", async () => {
    mocks.check.mockResolvedValue({ state: "refused", code: "peer_revoked" });
    await open();
    expect(await screen.findByText("This device has been removed from your server. What you write here will not be sent there.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Erase this copy" })).toBeNull();
  });

  // a server put back to before the pairing does not know the device either: nothing says it was removed
  it("a server that only does not know this device is not said to have removed it, here or on the sync line", async () => {
    mocks.check.mockResolvedValue({ state: "refused", code: "unauthorized" });
    await open();
    const unknown = "Your server does not recognize this device. What you write here will not be sent there.";
    expect(await screen.findByText(unknown)).toBeTruthy();
    declareHost("localTrial");
    expect(hubSyncSentence({ standing: "stopped", lastSyncAt: null, refusal: "unauthorized", nextTryAt: null, stuckOn: null, unsent: 1, waitUntil: null })).toBe(unknown);
  });

  it("the sync line of a browser that was removed says what is written here will not be sent", () => {
    const sync = (refusal: string) => ({ standing: "stopped" as const, lastSyncAt: null, refusal, nextTryAt: null, stuckOn: null, unsent: 1, waitUntil: null });
    // nothing declared: the desktop app's page
    expect(hubSyncSentence(sync("unauthorized"))).toBe("This computer was removed from your devices and no longer syncs. What is on it stays.");
    declareHost("localTrial");
    for (const code of ["peer_unknown", "peer_revoked"]) {
      expect(hubSyncSentence(sync(code))).toBe("This device has been removed from your server. What you write here will not be sent there.");
    }
  });

  it("a server restored from a backup is said as such, its sentence loaded first", async () => {
    mocks.check.mockResolvedValue({ state: "refused", code: "peer_hub_restored" });
    await open();
    expect(await screen.findByText("Your server was restored from a backup, so syncing stopped.")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/My devices/);
  });

  it("…and when the removal is what finds it: the browser version has no My devices to send the person to", async () => {
    mocks.remove.mockRejectedValue(new ApiError(409, JSON.stringify({ error: "peer_hub_changed" })));
    await typeAndErase(await open());
    expect((await screen.findByRole("alert")).textContent).toBe("Your server was restored from a backup, so syncing stopped.");
    expect(mocks.erase).not.toHaveBeenCalled();
  });

  it("a part of the app that did not load is said as such, not as a server that cannot be reached", async () => {
    mocks.check.mockRejectedValue(new TypeError("Failed to fetch dynamically imported module: https://x/_astro/letGo.js"));
    await open();
    expect(await screen.findByText("Part of Onden did not load, so nothing was erased. Try again; if it still does not, reload the page.")).toBeTruthy();
  });

  // Settings draws another layout when the window narrows, and the row that was pressed goes with the old one
  it("the dialog outlives the settings row it was opened from, an erase that fails included", async () => {
    let refuse!: (error: Error) => void;
    mocks.erase.mockReturnValue(new Promise<void>((_ok, no) => { refuse = no; }));
    const user = userEvent.setup();
    const view = render(<Screen row />);
    await user.click(screen.getByRole("button", { name: "Use the server only…" }));
    await typeAndErase(user);
    await vi.waitFor(() => expect(mocks.erase).toHaveBeenCalled());
    view.rerender(<Screen row={false} />);
    refuse(new Error("no"));
    expect(await screen.findByText("This device is off your server's list, but its copy has not been erased yet.")).toBeTruthy();
  });

  it("a wrong password keeps the dialog, says so and erases nothing", async () => {
    mocks.remove.mockRejectedValue(new ApiError(409, JSON.stringify({ error: "fresh_proof_wrong_password" })));
    await typeAndErase(await open());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(mocks.erase).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Erase this copy" })).toBeTruthy();
  });

  it("an erase the browser refused is said, and can be tried again", async () => {
    mocks.erase.mockRejectedValueOnce(new Error("no")).mockResolvedValue(undefined);
    const user = await open();
    await typeAndErase(user);
    expect(await screen.findByText("This device is off your server's list, but its copy has not been erased yet.")).toBeTruthy();
    expect(mocks.leaveFor).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(mocks.leaveFor).toHaveBeenCalledWith(HUB));
  });

  it("after an erase that failed the page's saving has stopped: the dialog cannot be closed back to the notes, only tried again or the page reopened", async () => {
    mocks.erase.mockRejectedValue(new Error("no"));
    const user = await open();
    await typeAndErase(user);
    expect(await screen.findByText("This device is off your server's list, but its copy has not been erased yet.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.getByText("This device is off your server's list, but its copy has not been erased yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reopen" }));
    expect(mocks.reload).toHaveBeenCalledOnce();
  });
});
