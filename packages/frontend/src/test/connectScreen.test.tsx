// The consent page's promises: nothing that widens access is chosen for the owner, where the answer goes is always said,
// and allowing with nothing to read says so once before it goes through.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectDetails } from "@onden/contract";

const read = vi.hoisted(() => vi.fn());
const answer = vi.hoisted(() => vi.fn());
vi.mock("../lib/data", async (actual) => ({ ...(await actual<typeof import("../lib/data")>()), aiSignIn: { read, answer } }));

import ConnectScreen from "../components/ConnectScreen";

const details: ConnectDetails = {
  id: "r1", kind: "code", client_name: "Claude Code (study)", client_site: null,
  returns_to: { this_computer: true, host: "127.0.0.1:1" }, asked_access: "write",
  agents: [{ id: "a1", name: "Helper", writes_directly: false, space_ids: ["s1"] }],
  spaces: [{ id: "s1", name: "Course", ai_reading_on: true }, { id: "s2", name: "Diary", ai_reading_on: false }],
  durations: [1, 7, 30, 90, 365],
};

async function open(over: Partial<ConnectDetails> = {}) {
  read.mockResolvedValue({ ...details, ...over });
  render(<ConnectScreen requestId="r1" onDone={() => {}} />);
  await screen.findByRole("button", { name: "Allow" });
}

beforeEach(() => { read.mockReset(); answer.mockReset().mockResolvedValue({ redirect_to: null }); });

describe("the consent page", () => {
  it("chooses read only, 30 days and no space, and leaves a space closed to AI without a switch", async () => {
    await open();
    expect(screen.getByRole("combobox", { name: "Permission" })).toHaveValue("read");
    expect(screen.getByRole("combobox", { name: "Duration" })).toHaveValue("30");
    expect(screen.getByRole("textbox", { name: /Name/ })).toHaveValue("Claude Code (study)");
    expect(screen.getByRole("switch", { name: "Course" })).not.toBeChecked();
    expect(screen.queryByRole("switch", { name: "Diary" })).toBeNull();
    expect(screen.getByText("Not open to AI")).toBeInTheDocument();
  });

  it("says once that nothing can be read, then allows", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(screen.getByRole("alert")).toHaveTextContent("No space chosen");
    expect(answer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith("r1", {
      allow: true, ai: { new_name: "Claude Code (study)" }, access: "read", space_ids: [], days: 30,
    }));
  });

  it("shows an existing AI's spaces as on, needs no name and no warning", async () => {
    await open();
    fireEvent.change(screen.getByRole("combobox", { name: "Identity" }), { target: { value: "a1" } });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("switch", { name: "Course" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Course" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  it("names a website the answer goes to, and the publisher the server checked", async () => {
    await open({ returns_to: { this_computer: false, host: "ai.example.com" }, client_site: "claude.ai" });
    expect(screen.getByText("The answer goes to ai.example.com.")).toBeInTheDocument();
    expect(screen.getByText("Its description is published by claude.ai.")).toBeInTheDocument();
  });

  it("says where the answer goes on this device and for a code, and that a self-registered name is only a claim", async () => {
    await open();
    expect(screen.getByText("The answer goes to a program on this device.")).toBeInTheDocument();
    expect(screen.getByText("The program chose this name itself.")).toBeInTheDocument();
  });

  it("says a code's answer goes to the program that showed it", async () => {
    await open({ kind: "device", returns_to: null });
    expect(screen.getByText("The answer goes to the program that showed the code.")).toBeInTheDocument();
  });

  it("does not call a published name self-reported", async () => {
    await open({ client_site: "claude.ai" });
    expect(screen.queryByText("The program chose this name itself.")).toBeNull();
  });
});
