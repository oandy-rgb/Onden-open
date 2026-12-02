// The two screens of adding a computer to the owner's devices (transport batch 8): the owner's answer on the server's page (components/PairConfirmDialog.tsx) and
// the desktop app's join screen (settings/JoinDevicesSetting.tsx). The server decides everything; these check what the screens send, show and do not show.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readRequest: vi.fn(), confirm: vi.fn(), hubState: vi.fn(), startPairing: vi.fn(), collect: vi.fn(), join: vi.fn(), cancel: vi.fn(), issue: vi.fn(),
}));
vi.mock("../lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  freshProof: { issue: mocks.issue },
  peerPairing: { readRequest: mocks.readRequest, confirm: mocks.confirm, hubState: mocks.hubState, startPairing: mocks.startPairing, collect: mocks.collect, join: mocks.join, cancel: mocks.cancel },
}));

import PairConfirmDialog from "../components/PairConfirmDialog";
import { JoinDevicesSetting } from "../settings/JoinDevicesSetting";
import { ApiError } from "../lib/api";

const refusedWith = (status: number, code: string) => new ApiError(status, JSON.stringify({ error: code }));
const NO_TECH = /uuid|json|node|credential|token|ondp_|request id|[0-9a-f]{8}-[0-9a-f]{4}/i;

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe("the owner's answer on the server's page", () => {
  it("shows the name and the kind but no digits; the owner types the six digits and the password, and the device is admitted with what was typed", async () => {
    mocks.readRequest.mockResolvedValue({ name: "辦公室的筆電", kind: "desktop", madeSecondsAgo: 140, expiresInSeconds: 460 });
    mocks.issue.mockResolvedValue("ticket-1");
    mocks.confirm.mockResolvedValue({ name: "辦公室的筆電" });
    const user = userEvent.setup();
    render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/辦公室的筆電/);
    expect(dialog.textContent).toMatch(/Desktop app/);
    // how long ago it was asked, in whole minutes, so a link to someone else's older request does not look like the one just started
    expect(dialog.textContent).toMatch(/This request was made 2 minutes ago\./);
    expect(dialog.textContent).not.toMatch(/\d{3} ?\d{3}/);
    expect(dialog.textContent).not.toMatch(NO_TECH);
    await user.type(screen.getByLabelText("Your password, to confirm that it is you"), "the password");
    const add = screen.getByRole("button", { name: "Add this device" });
    expect((add as HTMLButtonElement).disabled).toBe(true); // no digits typed yet
    await user.type(screen.getByLabelText("Type the six digits shown on that computer's screen"), "482 91");
    expect((add as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Type the six digits shown on that computer's screen"), "3");
    await user.click(add);
    // the device takes the notes when the owner presses its button: the phone says so, and no more than that
    expect(await screen.findByText(/is added\. Now, on that computer, press “Take the notes”/)).toBeTruthy();
    expect(mocks.issue).toHaveBeenCalledWith("admit_node", { kind: "password", password: "the password" });
    expect(mocks.confirm).toHaveBeenCalledWith("2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f", "482913", "ticket-1");
  });

  it("a wrong number is said in plain words and can be typed again; the third ends the request", async () => {
    mocks.readRequest.mockResolvedValue({ name: "辦公室的筆電", kind: "desktop", madeSecondsAgo: 20, expiresInSeconds: 580 });
    mocks.issue.mockResolvedValue("ticket-1");
    mocks.confirm.mockRejectedValueOnce(refusedWith(409, "peer_code_mismatch")).mockRejectedValueOnce(refusedWith(409, "peer_request_voided"));
    const user = userEvent.setup();
    render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
    await user.type(await screen.findByLabelText("Your password, to confirm that it is you"), "the password");
    const digits = screen.getByLabelText("Type the six digits shown on that computer's screen");
    await user.type(digits, "111111");
    await user.click(screen.getByRole("button", { name: "Add this device" }));
    expect(await screen.findByText(/not the number on the other computer's screen/)).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/peer_code_mismatch/);
    await user.clear(digits);
    await user.type(digits, "222222");
    await user.click(screen.getByRole("button", { name: "Add this device" }));
    expect(await screen.findByText(/Three wrong numbers/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add this device" })).toBeNull();
  });

  it("says how long ago the request was made in plain words: just now under a minute, then whole minutes", async () => {
    for (const [seconds, sentence] of [[20, "This request was made just now."], [75, "This request was made 1 minute ago."], [545, "This request was made 9 minutes ago."]] as const) {
      mocks.readRequest.mockResolvedValue({ name: "辦公室的筆電", kind: "desktop", madeSecondsAgo: seconds, expiresInSeconds: 600 - seconds });
      const { unmount } = render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
      expect((await screen.findByRole("dialog")).textContent).toContain(sentence);
      unmount();
    }
  });

  it("a server without the feature answers nothing, and nothing is shown", async () => {
    mocks.readRequest.mockResolvedValue(null);
    const { container } = render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
    await waitFor(() => expect(mocks.readRequest).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("a request that ran out is said in plain words, and nothing is confirmed", async () => {
    mocks.readRequest.mockRejectedValue(refusedWith(404, "peer_request_unknown"));
    render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toMatch(/peer_request_unknown/);
    expect(dialog.textContent).not.toMatch(NO_TECH);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});

describe("the desktop app's join screen", () => {
  it("is not there at all where the server has no join screen", async () => {
    mocks.hubState.mockResolvedValue(null);
    const { container } = render(<JoinDevicesSetting />);
    await waitFor(() => expect(mocks.hubState).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("asks for the address, shows a QR code and the six digits, asks the server every 2 seconds, and takes the notes once the phone confirmed", async () => {
    mocks.hubState.mockResolvedValue({ state: "none" });
    mocks.startPairing.mockResolvedValue({ state: "pairing", hubUrl: "https://onden.example.ts.net", qr: "https://onden.example.ts.net/?pair=2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f", code: "482913", expiresInSeconds: 600 });
    mocks.collect.mockResolvedValueOnce({ state: "pairing", hubUrl: "https://onden.example.ts.net", qr: "https://onden.example.ts.net/?pair=x", code: "482913", expiresInSeconds: 598 })
      .mockResolvedValueOnce({ state: "added", hubUrl: "https://onden.example.ts.net" });
    mocks.join.mockResolvedValue({ pages: 3, rows: 120 });
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await user.click(await screen.findByRole("button", { name: "Join your devices…" }));
    const address = screen.getByLabelText("Your server's address");
    await user.clear(address);
    await user.type(address, "https://onden.example.ts.net");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("img", { name: "QR code to scan with your phone" })).toBeTruthy();
    expect(screen.getByText("482 913")).toBeTruthy();
    expect(mocks.startPairing).toHaveBeenCalledWith("https://onden.example.ts.net", "This computer");
    expect(screen.getByRole("dialog").textContent).not.toMatch(NO_TECH);
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledTimes(2), { timeout: 6000 });
    await user.click(await screen.findByRole("button", { name: "Take the notes" }));
    expect(await screen.findByText(/this computer has your server's notes/)).toBeTruthy();
    expect(mocks.join).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("a join that was cut is said in plain words and can be tried again", async () => {
    mocks.hubState.mockResolvedValue({ state: "added", hubUrl: "https://onden.example.ts.net" });
    mocks.join.mockRejectedValueOnce(refusedWith(409, "join_incomplete")).mockResolvedValueOnce({ pages: 1, rows: 10 });
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await user.click(await screen.findByRole("button", { name: "Join your devices…" }));
    await user.click(screen.getByRole("button", { name: "Take the notes" }));
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("dialog").textContent).not.toMatch(/join_incomplete/);
    await act(async () => { await user.click(again); });
    expect(await screen.findByText(/this computer has your server's notes/)).toBeTruthy();
  });

  it("a computer already joined says so, with the server's address the owner typed", async () => {
    mocks.hubState.mockResolvedValue({ state: "joined", hubUrl: "https://onden.example.ts.net" });
    render(<JoinDevicesSetting />);
    expect(await screen.findByText(/joined to your server: https:\/\/onden\.example\.ts\.net/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Join your devices…" })).toBeNull();
  });
});
