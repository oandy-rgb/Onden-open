// Settings › My devices → 「這台裝置怎麼存筆記？」 and the browser version's page that sets the copy up: what refuses, and that nothing is chosen
// before the notes and the program are here.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeviceStoreDialog } from "../settings/DeviceStoreDialog";
import KeepingCopy from "../browserApp/KeepingCopy";

const seen = vi.hoisted(() => [] as string[]);
const facts = vi.hoisted(() => ({ held: 0, kept: true as boolean | null, phone: false, copy: "getting" as string, confirmFails: false }));
vi.mock("../lib/data", () => ({
  letGo: { heldHere: async () => facts.held },
  peerPairing: {
    hubState: async () => ({ state: "none" }),
    startPairing: async () => ({ state: "pairing", qr: "https://onden.test/?pair=r1", code: "123456" }),
    collect: async () => ({ state: "added" }),
    join: async () => { seen.push("join"); },
    cancel: async () => { seen.push("cancel"); },
  },
}));
vi.mock("../lib/deviceMode", () => ({
  startOwnCopy: () => seen.push("start"),
  finishOnServerPage: () => { seen.push("finish"); return true; },
  admitThisBrowser: async () => { if (facts.confirmFails) throw new Error("refused"); seen.push("admit"); },
  goToServerPage: async () => { seen.push("server"); },
}));
vi.mock("../lib/storagePersist", () => ({ requestPersistentStorage: async () => facts.kept }));
vi.mock("../lib/mediaQuery", async (load) => ({ ...(await load<typeof import("../lib/mediaQuery")>()), isPhoneScreen: () => facts.phone }));
vi.mock("../lib/keptProgram", () => ({ useKeptProgram: () => ({ copy: facts.copy }), downloadProgramNow: async () => {}, keepProgramNow: () => seen.push("program") }));

beforeEach(() => { seen.length = 0; Object.assign(facts, { held: 0, kept: true, phone: false, copy: "getting", confirmFails: false }); });
afterEach(cleanup);

const keepButton = () => screen.getByRole("button", { name: "Keep a copy here" }) as HTMLButtonElement;

it.each([
  ["owner_only", false], ["members", false], ["ready", true],
] as const)("refuses before anything is downloaded: %s, phone %s", (may, phone) => {
  facts.phone = phone;
  render(<DeviceStoreDialog may={may} onClose={() => {}} />);
  expect(keepButton().disabled).toBe(true);
  expect(screen.getByRole("status")).toBeTruthy();
});

it.each([
  ["something is not sent", { held: 2 }, "2 changes have not been sent yet"],
  ["the browser will not promise to keep the data", { kept: false }, "did not promise to keep the data"],
  ["the browser cannot say", { kept: null }, "did not promise to keep the data"],
])("does not leave when %s", async (_name, change, words) => {
  Object.assign(facts, change);
  render(<DeviceStoreDialog may="ready" onClose={() => {}} />);
  fireEvent.click(keepButton());
  await screen.findByText(new RegExp(words));
  expect(seen).toEqual([]);
});

it("goes to set the copy up when nothing stands in the way", async () => {
  render(<DeviceStoreDialog may="ready" onClose={() => {}} />);
  fireEvent.click(keepButton());
  await waitFor(() => expect(seen).toEqual(["start"]));
});

const start = async () => {
  fireEvent.change(screen.getByLabelText("你在伺服器的密碼"), { target: { value: "pw" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "開始" })); });
};

it("hands the last step to the server page only once the notes are here and the whole program is", async () => {
  const view = render(<KeepingCopy persisted />);
  await start();
  expect(seen).toEqual(["admit", "join", "program"]);
  facts.copy = "ready";
  await act(async () => { view.rerender(<KeepingCopy persisted />); });
  expect(seen).toEqual(["admit", "join", "program", "finish"]);
});

it("a refusal takes nothing and chooses nothing, and leaving goes back to the server page", async () => {
  facts.confirmFails = true;
  facts.copy = "ready";
  render(<KeepingCopy persisted />);
  await start();
  expect(seen).toEqual([]);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "取消" })); });
  expect(seen).toEqual(["cancel", "server"]);
});

it("without the promise to keep the data there is no way on", () => {
  render(<KeepingCopy persisted={false} />);
  expect(screen.queryByRole("button", { name: "開始" })).toBeNull();
});
