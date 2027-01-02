// The two screens of adding a computer to the owner's devices (transport batch 8): the owner's answer on the server's page (components/PairConfirmDialog.tsx) and
// the desktop app's join screen (settings/JoinDevicesSetting.tsx). The server decides everything; these check what the screens send, show and do not show.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readRequest: vi.fn(), confirm: vi.fn(), hubState: vi.fn(), startPairing: vi.fn(), collect: vi.fn(), join: vi.fn(), cancel: vi.fn(), issue: vi.fn(),
  syncNow: vi.fn(), myDevices: vi.fn(), renameDevice: vi.fn(), removeDevice: vi.fn(), confirmDialog: vi.fn(), removeHubDevice: vi.fn(),
  startRebuilt: vi.fn(), leave: vi.fn(), differences: vi.fn(), difference: vi.fn(), putBack: vi.fn(), finishDifferences: vi.fn(), duty: vi.fn(), moveDuty: vi.fn(), takeDutyBack: vi.fn(),
}));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("../lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  freshProof: { issue: mocks.issue },
  peerPairing: {
    readRequest: mocks.readRequest, confirm: mocks.confirm, hubState: mocks.hubState, startPairing: mocks.startPairing, collect: mocks.collect, join: mocks.join, cancel: mocks.cancel,
    syncNow: mocks.syncNow, myDevices: mocks.myDevices, renameDevice: mocks.renameDevice, removeDevice: mocks.removeDevice,
    removeHubDevice: mocks.removeHubDevice,
  },
  // the ways back are loaded on use (lib/data/peerWaysBack.ts, out of the boot JS)
  loadPeerWaysBack: async () => ({
    startRebuilt: mocks.startRebuilt, leave: mocks.leave, differences: mocks.differences, difference: mocks.difference, putBack: mocks.putBack,
    finishDifferences: mocks.finishDifferences, duty: mocks.duty, moveDuty: mocks.moveDuty, takeDutyBack: mocks.takeDutyBack,
  }),
}));

import PairConfirmDialog from "../components/PairConfirmDialog";
import { JoinDevicesSetting } from "../settings/JoinDevicesSetting";
import { MyDevicesSetting } from "../settings/MyDevicesSetting";
import { ApiError } from "../lib/api";
import { peerFailureText } from "../lib/peerStatus";
import { declareHost } from "../lib/hostCapabilities";
import { openStep } from "./helpers/openStep";

const refusedWith = (status: number, code: string) => new ApiError(status, JSON.stringify({ error: code }));
const PAIR_LINK = "https://onden.example.ts.net/?pair=2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f";
const NO_TECH = /uuid|json|node|credential|token|ondp_|request id|[0-9a-f]{8}-[0-9a-f]{4}/i;

// what GET /api/me/devices answers (backend services/myDevices.ts): the server's row first, then this device, then the computers
const serverRow = { key: "server", role: "server", name: "onden.example.ts.net", icon: "server", thisDevice: false, joined: null };
const connected = (name: string | null, thisDevice = false, icon = "phone") => ({ key: `connected-${name}`, role: "connected", name, icon, thisDevice, joined: null });
const computers = (devices: Array<Record<string, unknown>>, self?: string) =>
  devices.map((d) => ({ key: `joined-${d.id}`, role: "joined", name: d.name, icon: "computer", thisDevice: d.id === self, joined: d }));
const serverPage = (devices: Array<Record<string, unknown>>, before: object[] = []) => ({ page: "server", rows: [serverRow, ...before, ...computers(devices)], addable: true, problem: null });

beforeEach(() => {
  vi.clearAllMocks();
  // nothing to look through and the server on duty, unless a test says otherwise
  mocks.differences.mockResolvedValue(null);
  mocks.duty.mockResolvedValue(null);
});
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
    mocks.confirm.mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "peer_code_mismatch", detail: "the six digits are not the ones the device shows" }))).mockRejectedValueOnce(refusedWith(409, "peer_request_voided"));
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
  // a refusal whose code is a whole sentence (the note routes) keeps its own wording; a bare 403 reads as no permission
  it("keeps the wording a refusal already has", () => {
    expect(peerFailureText(new ApiError(422, JSON.stringify({ error: "title is required" })), "-")).toBe("The request wasn't valid.");
    expect(peerFailureText(new ApiError(403, JSON.stringify({ error: "not yours" })), "-")).toBe("You don't have permission to do that.");
  });

  // the server's `detail` is a developer's sentence: in an English page it counts as "translated" (serverErrors.ts), so these screens word a refusal by its code
  it("words a refusal by its code and never shows the server's own sentence", async () => {
    mocks.hubState.mockResolvedValue({ state: "none" });
    mocks.startPairing
      .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "peer_already_joined", detail: "RAW this device has joined" })))
      .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: "peer_something_new", detail: "RAW server words" })));
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await openStep("Join your devices");
    await user.click(screen.getByRole("button", { name: "Join your devices…" }));
    await user.type(screen.getByLabelText("Your server's address"), "onden.example.ts.net");
    for (const sentence of [/This computer has joined already\./, /Something went wrong on the server\./]) {
      await user.click(screen.getByRole("button", { name: "Next" }));
      expect(await screen.findByText(sentence)).toBeTruthy();
      expect(screen.getByRole("dialog").textContent).not.toContain("RAW");
    }
  });

  it("is not there at all where the server has no join screen", async () => {
    mocks.hubState.mockResolvedValue(null);
    const { container } = render(<JoinDevicesSetting />);
    await waitFor(() => expect(mocks.hubState).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("asks for the address, shows a QR code and the six digits, asks the server every 2 seconds, and takes the notes once the phone confirmed", async () => {
    mocks.hubState.mockResolvedValue({ state: "none" });
    mocks.startPairing.mockResolvedValue({ state: "pairing", hubUrl: "https://onden.example.ts.net", qr: PAIR_LINK, code: "482913", expiresInSeconds: 600 });
    mocks.collect.mockResolvedValueOnce({ state: "pairing", hubUrl: "https://onden.example.ts.net", qr: "https://onden.example.ts.net/?pair=x", code: "482913", expiresInSeconds: 598 })
      .mockResolvedValueOnce({ state: "added", hubUrl: "https://onden.example.ts.net" });
    mocks.join.mockResolvedValue({ pages: 3, rows: 120 });
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await openStep("Join your devices");
    await user.click(screen.getByRole("button", { name: "Join your devices…" }));
    const address = screen.getByLabelText("Your server's address");
    await user.clear(address);
    await user.type(address, "https://onden.example.ts.net");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("img", { name: "QR code to scan with your phone" })).toBeTruthy();
    expect(screen.getByText("482 913")).toBeTruthy();
    expect(mocks.startPairing).toHaveBeenCalledWith("https://onden.example.ts.net", "This computer");
    // the scan is the phone's own camera; and with no phone at hand, the same link can be copied or opened in any browser signed in to the server
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/phone's camera/);
    expect(dialog.textContent).toMatch(/any browser signed in to your server/);
    expect(dialog.textContent).toContain(PAIR_LINK);
    const open = screen.getByRole("link", { name: "Open in browser" });
    expect(open.getAttribute("href")).toBe(PAIR_LINK);
    expect(open.getAttribute("target")).toBe("_blank"); // the desktop app hands a new window to another site to the system browser
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(PAIR_LINK);
    // the link is the one thing carried to another device (docs/decisions/ui-no-technical-details.md); nothing else technical is shown
    expect(dialog.textContent!.replaceAll(PAIR_LINK, "")).not.toMatch(NO_TECH);
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledTimes(2), { timeout: 6000 });
    await user.click(await screen.findByRole("button", { name: "Take the notes" }));
    expect(await screen.findByText(/this computer has your server's notes/)).toBeTruthy();
    expect(mocks.join).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("on the browser version, which may be a phone, it says this device, never this computer", async () => {
    declareHost("localTrial");
    mocks.hubState.mockResolvedValue({ state: "none" });
    mocks.startPairing.mockResolvedValue({ state: "pairing", hubUrl: "https://onden.example.ts.net", qr: PAIR_LINK, code: "482913", expiresInSeconds: 600 });
    mocks.collect.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    const { container } = render(<JoinDevicesSetting />);
    await openStep("Join your devices");
    await user.click(screen.getByRole("button", { name: "Join your devices…" }));
    expect(container.ownerDocument.body.textContent).toMatch(/Makes this device one of your devices/);
    expect(screen.getByLabelText("A name for this device, as your phone will show it")).toBeTruthy();
    expect(container.ownerDocument.body.textContent).not.toMatch(/this computer/i);
    const address = screen.getByLabelText("Your server's address");
    await user.clear(address);
    await user.type(address, "https://onden.example.ts.net");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("link", { name: "Open in browser" })).toBeTruthy();
    expect(mocks.startPairing).toHaveBeenCalledWith("https://onden.example.ts.net", "My browser");
  });

  it("a join that was cut is said in plain words and can be tried again", async () => {
    mocks.hubState.mockResolvedValue({ state: "added", hubUrl: "https://onden.example.ts.net" });
    mocks.join.mockRejectedValueOnce(refusedWith(409, "join_incomplete")).mockResolvedValueOnce({ pages: 1, rows: 10 });
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await openStep("Join your devices");
    await user.click(screen.getByRole("button", { name: "Join your devices…" }));
    await user.click(screen.getByRole("button", { name: "Take the notes" }));
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("dialog").textContent).not.toMatch(/join_incomplete/);
    await act(async () => { await user.click(again); });
    expect(await screen.findByText(/this computer has your server's notes/)).toBeTruthy();
  });

  it("a computer already joined says so, with the server's address the owner typed", async () => {
    mocks.hubState.mockResolvedValue({ state: "joined", hubUrl: "https://onden.example.ts.net", sync: { standing: "never", lastSyncAt: null, refusal: null, nextTryAt: null, stuckOn: null, waitUntil: null } });
    render(<JoinDevicesSetting />);
    expect(await screen.findByText(/Your server: https:\/\/onden\.example\.ts\.net/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Join your devices…" })).toBeNull();
  });
});

describe("the desktop app once it joined (transport batch 10)", () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  const joined = (sync: object) => ({ state: "joined", hubUrl: "https://onden.example.ts.net", sync: { lastSyncAt: null, refusal: null, nextTryAt: null, stuckOn: null, waitUntil: null, ...sync } });

  it("says where its syncing stands in plain words, and 「現在同步」 syncs and reads the line again", async () => {
    mocks.hubState.mockResolvedValueOnce(joined({ standing: "retrying", lastSyncAt: minutesAgo(90), refusal: "peer_unreachable" }))
      .mockResolvedValue(joined({ standing: "synced", lastSyncAt: minutesAgo(0) }));
    mocks.syncNow.mockResolvedValue({ done: true });
    const user = userEvent.setup();
    const { container } = render(<JoinDevicesSetting />);
    expect(await screen.findByText(/Cannot reach your server \(last synced .+\)\. It tries again by itself\./)).toBeTruthy();
    expect(container.textContent).toContain("https://onden.example.ts.net");
    expect(container.textContent).toMatch(/syncs once more before it closes/);
    expect(container.textContent).not.toMatch(/peer_unreachable/);
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText(/^Synced · /)).toBeTruthy();
    expect(mocks.syncNow).toHaveBeenCalledTimes(1);
  });

  it("on the browser version (transport batch 11): the sync line and 「現在同步」 only, no way back that sets the copy aside and no duty, and what closing the tab means", async () => {
    // the page's kind is emptied after every test (src/test/setup.ts, lib/moduleState.ts)
    declareHost("localTrial");
    {
      mocks.hubState.mockResolvedValue(joined({ standing: "stopped", refusal: "peer_revoked", lastSyncAt: minutesAgo(5) }));
      const { container } = render(<JoinDevicesSetting />);
      expect(await screen.findByText(/removed from your server\. What you write here will not be sent there/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Sync now" })).toBeTruthy();
      expect(container.textContent).toMatch(/syncs while Onden is open in it/);
      expect(container.textContent).not.toMatch(/syncs once more before it closes/);
      // the ways back and the duty are the desktop's (backend routes/peer.ts mounts them there only)
      expect(screen.queryByRole("button", { name: /join again/i })).toBeNull();
      expect(mocks.duty).not.toHaveBeenCalled();
      expect(mocks.differences).not.toHaveBeenCalled();
    }
  });

  it("each kind of stop has its own sentence, and none shows a code", async () => {
    for (const [refusal, sentence] of [
      ["peer_revoked", /removed from your devices/], ["peer_hub_changed", /restored from a backup/], ["peer_clone_suspected", /two copies of this computer/],
      ["bundle_gap", /has to join again/], ["peer_clock_apart", /clock and your server's are too far apart/], ["bundle_data_shape", /different versions/],
      ["workspace_busy", /busy taking in other changes/], ["rate_limited", /busy taking in other changes/],
      ["something_new", /could not be taken, so syncing stopped/],
      ["peer_device_id_kept", /put back from a backup in a way that stops syncing\. Join again/], ["peer_hub_id_kept", /Your server was put back from a backup/],
      ["peer_centre_older", /older version of Onden now\. It tries again by itself/],
      ["peer_copy_not_kept", /could not keep your notes \(a private window, or too little space\), so nothing was sent\. It goes on by itself/],
    ] as const) {
      const standing = refusal === "workspace_busy" || refusal === "rate_limited" ? "waiting" : refusal === "peer_centre_older" || refusal === "peer_copy_not_kept" ? "retrying" : "stopped";
      mocks.hubState.mockResolvedValue(joined({ standing, refusal, lastSyncAt: minutesAgo(5) }));
      const { container, unmount } = render(<JoinDevicesSetting />);
      await waitFor(() => expect(container.textContent).toMatch(sentence));
      expect(container.textContent).not.toMatch(new RegExp(refusal));
      expect(container.textContent).not.toMatch(NO_TECH);
      unmount();
    }
  });
});

describe("changes that could not be taken in because of a fault in Onden (A71)", () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  it("the desktop names the notes its server's changes stopped at, by title (「未命名」 for one without), says it tries again by itself, and shows no code", async () => {
    mocks.hubState.mockResolvedValue({ state: "joined", hubUrl: "https://onden.example.ts.net", sync: { standing: "retrying", lastSyncAt: minutesAgo(5), refusal: "bundle_derivation_failed", nextTryAt: minutesAgo(-1), stuckOn: ["讀書計畫", ""], waitUntil: null } });
    const { container } = render(<JoinDevicesSetting />);
    await waitFor(() => expect(container.textContent).toMatch(/could not be taken in on this computer\. Stopped at: “讀書計畫”, “Untitled”\. It tries again by itself; updating Onden fixes it\./));
    expect(container.textContent).not.toMatch(/Cannot reach your server/);
    expect(container.textContent).not.toMatch(/bundle_derivation_failed/);
    expect(container.textContent).not.toMatch(NO_TECH);
  });

  it("the desktop whose own changes the server could not take in says so (no notes: they are on the server's list), never that it cannot reach the server", async () => {
    mocks.hubState.mockResolvedValue({ state: "joined", hubUrl: "https://onden.example.ts.net", sync: { standing: "retrying", lastSyncAt: minutesAgo(5), refusal: "bundle_derivation_failed", nextTryAt: minutesAgo(-1), stuckOn: null, waitUntil: null } });
    const { container } = render(<JoinDevicesSetting />);
    await waitFor(() => expect(container.textContent).toMatch(/Your server could not take in some changes from this computer\. It tries again by itself; updating Onden on your server fixes it\./));
    expect(container.textContent).not.toMatch(/Cannot reach your server/);
  });

  it("the server's list says the same of a device whose changes it could not take in", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([{ id: "2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f", name: "辦公室的筆電", kind: "desktop", standing: "refused", lastSyncAt: null, refusal: "bundle_derivation_failed", stuckOn: ["期中考"] }]));
    const { container } = render(<MyDevicesSetting />);
    await waitFor(() => expect(container.textContent).toMatch(/could not be taken in on this server\. Stopped at: “期中考”\. It tries again by itself/));
    expect(container.textContent).not.toMatch(NO_TECH);
  });
});

describe("the owner's list of devices on the server's page (transport batch 10)", () => {
  const laptop = { id: "2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f", name: "辦公室的筆電", kind: "desktop", standing: "synced", lastSyncAt: new Date(Date.now() - 3 * 60_000).toISOString(), refusal: null, stuckOn: null };
  const home = { id: "7d1e2f43-6a3e-4c7f-9a51-1f3b2c4d5e70", name: "家裡的電腦", kind: "desktop", standing: "two_copies", lastSyncAt: null, refusal: null, stuckOn: null };

  it("is not there at all where there is nothing to list (the browser-only trial, a server too old to answer)", async () => {
    mocks.myDevices.mockResolvedValue({ page: "server", rows: [], addable: false, problem: null });
    const { container } = render(<MyDevicesSetting />);
    await waitFor(() => expect(mocks.myDevices).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("always shows the server first, marked, then the connected devices with this one marked, and no button on either", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([], [connected("Chrome · Android", true), connected(null, false, "browser")]));
    render(<MyDevicesSetting />);
    const list = await screen.findByRole("list", { name: "My devices" });
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["onden.example.ts.netServer", "Connected to the server", "Chrome · AndroidThis device", "Browser"]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/No computer is added yet/)).toBeNull();
  });

  it("lists each device with its name, kind and where it stands, and nothing technical", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([laptop, home]));
    const { container } = render(<MyDevicesSetting />);
    expect(await screen.findByText("辦公室的筆電")).toBeTruthy();
    expect(container.textContent).toMatch(/Synced · /);
    expect(container.textContent).toMatch(/two copies of this device/);
    expect(container.textContent).toMatch(/This phone is not a full copy/);
    expect(container.textContent).not.toMatch(NO_TECH);
  });

  it("draws every row as icon, name, mark, a joined computer's too; a row without a name says what it is", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([laptop], [connected(null, true, "computer"), connected(null, false, "browser")]));
    render(<MyDevicesSetting />);
    const lines = [...(await screen.findByRole("list", { name: "My devices" })).querySelectorAll("li")];
    // two lines name the groups (how each device keeps the notes) and have no icon
    expect(lines.filter((li) => li.querySelector("svg") === null).map((li) => li.textContent)).toEqual(["Keeps its own copy", "Connected to the server"]);
    const rows = lines.filter((li) => li.querySelector("svg") !== null);
    expect(rows).toHaveLength(4);
    expect(rows[1]!.textContent).toContain("辦公室的筆電");
    expect(rows[2]!.textContent).toBe("Desktop appThis device");
    expect(rows[3]!.textContent).toBe("Browser");
  });

  it("renames a device with what the owner typed, and shows the name the server kept", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([laptop]));
    mocks.renameDevice.mockResolvedValue({ name: "書房的筆電" });
    const user = userEvent.setup();
    render(<MyDevicesSetting />);
    await user.click(await screen.findByRole("button", { name: "Rename" }));
    const field = screen.getByLabelText("Name");
    await user.clear(field);
    await user.type(field, "書房的筆電 ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("書房的筆電")).toBeTruthy();
    expect(mocks.renameDevice).toHaveBeenCalledWith(laptop.id, "書房的筆電 ");
  });

  it("removes a device only once the owner confirmed and the server answered; a refusal keeps the row and says why in plain words", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([laptop, home]));
    mocks.confirmDialog.mockResolvedValueOnce(false).mockResolvedValue(true);
    mocks.removeDevice.mockRejectedValueOnce(refusedWith(403, "peer_owner_only")).mockResolvedValue({ removed: true });
    const user = userEvent.setup();
    render(<MyDevicesSetting />);
    const [first] = await screen.findAllByRole("button", { name: "Remove this device…" });
    await user.click(first!); // cancelled
    expect(mocks.removeDevice).not.toHaveBeenCalled();
    await user.click(first!); // refused by the server
    expect(await screen.findByText(/Only the owner/)).toBeTruthy();
    expect(screen.getByText("辦公室的筆電")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Remove this device…" })[0]!);
    await waitFor(() => expect(screen.queryByText("辦公室的筆電")).toBeNull());
    expect(screen.getByText("家裡的電腦")).toBeTruthy();
    expect(mocks.removeDevice).toHaveBeenLastCalledWith(laptop.id);
  });
});

describe("the owner's list of devices on one of the devices (local-node-account-mode §10, question 2)", () => {
  const laptop = { id: "2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f", name: "辦公室的筆電", kind: "desktop", standing: "synced", lastSyncAt: null, refusal: null, stuckOn: null };
  const lost = { id: "7d1e2f43-6a3e-4c7f-9a51-1f3b2c4d5e70", name: "遺失的平板", kind: "browser", standing: "synced", lastSyncAt: null, refusal: null, stuckOn: null };

  it("lists the server's devices through this device, and removes one there only with the owner's password of the server; a wrong one removes nothing", async () => {
    mocks.myDevices.mockResolvedValue({ page: "copy", rows: [serverRow, ...computers([laptop, lost], laptop.id)], addable: false, problem: null });
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.removeHubDevice.mockRejectedValueOnce(refusedWith(403, "fresh_proof_wrong_password")).mockResolvedValue({ removed: true });
    const user = userEvent.setup();
    render(<MyDevicesSetting />);
    expect(await screen.findByText("遺失的平板")).toBeTruthy();
    // the server it joined and this device are marked, each listed once
    expect(screen.getAllByText("This device")).toHaveLength(1);
    expect(screen.getAllByText("辦公室的筆電")).toHaveLength(1);
    expect(screen.getByText("Server")).toBeTruthy();
    // the server's page renames; here the list is only the server's
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Remove this device…" })[1]!);
    const field = await screen.findByLabelText("Password");
    await user.type(field, "wrong");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("That password is not right.")).toBeTruthy();
    expect(screen.getByText("遺失的平板")).toBeTruthy();
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    await user.type(screen.getByLabelText("Password"), "right one");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("遺失的平板")).toBeNull());
    expect(mocks.removeHubDevice).toHaveBeenLastCalledWith(lost.id, "right one");
    expect(screen.getByText("辦公室的筆電")).toBeTruthy();
  });
});

describe("the desktop's ways back and what follows a new join (transport batch 10, second part)", () => {
  const joined = (sync: object) => ({ state: "joined", hubUrl: "https://onden.example.ts.net", sync: { standing: "stopped", lastSyncAt: null, nextTryAt: null, waitUntil: null, ...sync } });
  afterEach(() => { delete (window as unknown as { ondenDesktop?: unknown }).ondenDesktop; });

  it("a restored server offers joining again (first) and rebuilding; rebuilding goes on only once its warning is ticked, and shows nothing technical", async () => {
    mocks.hubState.mockResolvedValue(joined({ refusal: "peer_hub_changed" }));
    mocks.startRebuilt.mockResolvedValue({ state: "pairing", hubUrl: "https://new.example.ts.net", qr: "https://new.example.ts.net/?pair=x", code: "482913", expiresInSeconds: 600, rebuilt: true });
    mocks.collect.mockResolvedValue({ state: "pairing" });
    const user = userEvent.setup();
    const { container } = render(<JoinDevicesSetting />);
    expect(await screen.findByText(/Your server was restored from a backup, so syncing stopped\./)).toBeTruthy();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons.indexOf("Join again (recommended)")).toBeLessThan(buttons.indexOf("Rebuild the server from this computer…"));
    await user.click(screen.getByRole("button", { name: "Rebuild the server from this computer…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/version history, older handwriting, pictures and files will all be gone/);
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    // the steps and the address appear only once the warning is ticked
    expect(screen.queryByLabelText("Your server's address")).toBeNull();
    await user.click(screen.getByLabelText("I understand that these will be gone"));
    const address = screen.getByLabelText("Your server's address");
    await user.clear(address);
    await user.type(address, "https://new.example.ts.net");
    expect(next.disabled).toBe(false);
    await user.click(next);
    expect(mocks.startRebuilt).toHaveBeenCalledWith("https://new.example.ts.net", "This computer");
    expect(await screen.findByText("482 913")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).toMatch(/does not take them again/);
    expect(container.textContent + screen.getByRole("dialog").textContent).not.toMatch(NO_TECH);
    expect(screen.getByRole("dialog").textContent).not.toMatch(/peer_/);
  });

  it("unticking the warning stops it again: no pairing is started without it", async () => {
    mocks.hubState.mockResolvedValue(joined({ refusal: "peer_hub_restored" }));
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await user.click(await screen.findByRole("button", { name: "Rebuild the server from this computer…" }));
    const tick = screen.getByLabelText("I understand that these will be gone");
    await user.click(tick);
    await user.click(tick);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.startRebuilt).not.toHaveBeenCalled();
  });

  it("a removed computer joins again only once the owner confirmed: its notes are kept and the shell opens Onden again", async () => {
    mocks.hubState.mockResolvedValue(joined({ refusal: "unauthorized" }));
    mocks.confirmDialog.mockResolvedValueOnce(false).mockResolvedValue(true);
    mocks.leave.mockResolvedValue({ reopen: true, keptNotes: 12 });
    const relaunch = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { ondenDesktop: unknown }).ondenDesktop = { app: { relaunch } };
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    expect(await screen.findByText(/This computer was removed from your devices/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rebuild the server from this computer…" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Join again…" }));
    expect(mocks.leave).not.toHaveBeenCalled(); // cancelled
    await user.click(screen.getByRole("button", { name: "Join again…" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    expect(mocks.leave).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDialog.mock.calls[1]![0]).toMatch(/keeps everything on this computer as one backup first/);
  });

  it("says nothing was cleared when the owner chose to stay as Onden was opening again", async () => {
    mocks.hubState.mockResolvedValue(joined({ refusal: "unauthorized" }));
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.leave.mockResolvedValue({ reopen: true, keptNotes: 12 });
    (window as unknown as { ondenDesktop: unknown }).ondenDesktop = { app: { relaunch: vi.fn().mockResolvedValue({ ok: false }) } };
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    await user.click(await screen.findByRole("button", { name: "Join again…" }));
    expect(await screen.findByText(/nothing was cleared/)).toBeTruthy();
  });

  it("after joining again lists the notes that differ; 「放回這一份」 sends the text the owner was shown as now, and the note leaves the list", async () => {
    mocks.hubState.mockResolvedValue(joined({ standing: "synced", refusal: null, lastSyncAt: new Date().toISOString() }));
    mocks.differences.mockResolvedValue({ keptAt: "2026-12-07T10:00:00Z", notes: [{ id: "n1", title: "讀書計畫", kind: "changed" }, { id: "n2", title: "", kind: "missing" }] });
    mocks.difference.mockResolvedValue({ title: "讀書計畫", kept: "清空前的內容", now: "伺服器上的內容" });
    mocks.putBack.mockResolvedValue({ id: "n1" });
    const user = userEvent.setup();
    render(<JoinDevicesSetting />);
    expect(await screen.findByText(/2 notes on this computer were different before it was cleared/)).toBeTruthy();
    expect(screen.getByText("Untitled")).toBeTruthy();
    expect(screen.getByText("Not on this computer now")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Look at both" })[0]!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/清空前的內容/);
    expect(dialog.textContent).toMatch(/伺服器上的內容/);
    await user.click(screen.getByRole("button", { name: "Put this one back" }));
    await waitFor(() => expect(screen.queryByText("讀書計畫")).toBeNull());
    expect(mocks.putBack).toHaveBeenCalledWith("n1", "伺服器上的內容");
  });

  it("offers to run the jobs here only after the server has been out of reach for days, and moves them back", async () => {
    mocks.hubState.mockResolvedValue(joined({ standing: "retrying", refusal: "peer_unreachable" }));
    mocks.duty.mockResolvedValueOnce({ node: "desktop", where: "server", serverAwayDays: 1 });
    const user = userEvent.setup();
    const first = render(<JoinDevicesSetting />);
    await screen.findByText(/Cannot reach your server/);
    await waitFor(() => expect(mocks.duty).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Run them on this computer" })).toBeNull();
    first.unmount();
    mocks.duty.mockResolvedValue({ node: "desktop", where: "server", serverAwayDays: 5 });
    mocks.moveDuty.mockResolvedValueOnce({ node: "desktop", where: "here", serverAwayDays: 5 }).mockResolvedValueOnce({ node: "desktop", where: "server", serverAwayDays: 5 });
    render(<JoinDevicesSetting />);
    expect(await screen.findByText(/it has been out of reach for 5 days, so they are paused/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Run them on this computer" }));
    expect(await screen.findByText("Repeating tasks, reminders and calendar updates run on this computer now.")).toBeTruthy();
    expect(mocks.moveDuty).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Run them on the server again" }));
    await waitFor(() => expect(mocks.moveDuty).toHaveBeenLastCalledWith(false));
  });

  it("the server's list says which computer runs the jobs, by the name the owner gave it", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([]));
    mocks.duty.mockResolvedValue({ node: "server", where: "device", deviceName: "辦公室的筆電", deviceId: "d-1" });
    render(<MyDevicesSetting />);
    expect(await screen.findByText(/run on “辦公室的筆電” now, not on this server/)).toBeTruthy();
  });

  it("the server takes the jobs back itself (a computer cleared and added again cannot let go of them): the line goes only once the server answered", async () => {
    mocks.myDevices.mockResolvedValue(serverPage([]));
    mocks.duty.mockResolvedValue({ node: "server", where: "device", deviceName: "辦公室的筆電", deviceId: "d-1" });
    mocks.takeDutyBack.mockRejectedValueOnce(refusedWith(403, "peer_owner_only")).mockResolvedValueOnce({ node: "server", where: "here", deviceName: null, deviceId: null });
    render(<MyDevicesSetting />);
    await userEvent.click(await screen.findByRole("button", { name: "Run them on this server again" }));
    expect(mocks.takeDutyBack).toHaveBeenCalledTimes(1);
    expect(mocks.takeDutyBack).toHaveBeenCalledWith("d-1"); // the holder the server named, nothing else
    // refused: the line stays, with the reason in plain words
    expect(await screen.findByText(/Only the owner of the workspace/)).toBeTruthy();
    expect(screen.getByText(/run on “辦公室的筆電” now/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Run them on this server again" }));
    await waitFor(() => expect(screen.queryByText(/run on “辦公室的筆電” now/)).toBeNull());
    expect(screen.queryByRole("button", { name: "Run them on this server again" })).toBeNull();
  });

  it("the phone's confirmation of a rebuilt server's computer says it takes nothing again", async () => {
    mocks.readRequest.mockResolvedValue({ name: "辦公室的筆電", kind: "desktop", madeSecondsAgo: 20, expiresInSeconds: 580, rebuilt: true });
    render(<PairConfirmDialog requestId="2c7e0f43-6a3e-4c7f-9a51-1f3b2c4d5e6f" />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/keeps its notes and takes nothing again/);
    expect(dialog.textContent).not.toMatch(NO_TECH);
  });
});
