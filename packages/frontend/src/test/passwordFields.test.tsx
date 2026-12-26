// The boxes a sign-in password is typed into (sign in, sign up, "confirm that it is you", removing a device): hidden as typed, filled by a password manager, and pasting
// into them is never stopped.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/auth-client", () => ({
  authClient: { signIn: { email: vi.fn(), social: vi.fn() }, signUp: { email: vi.fn() } },
  fetchConfiguredProviders: () => Promise.resolve([]),
}));

vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: () => Promise.resolve(true) }));
// The list of devices as one of the devices sees it (GET /api/me/devices): there removing one asks for the server's password.
vi.mock("../lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  peerPairing: {
    myDevices: () => Promise.resolve({
      page: "copy", addable: false, problem: null,
      rows: [{ key: "joined-1", role: "joined", name: "Laptop", icon: "computer", thisDevice: false, joined: { id: "1", name: "Laptop", kind: "desktop", standing: "synced", lastSyncAt: null, refusal: null, stuckOn: null } }],
    }),
  },
}));

import LoginForm from "../components/LoginForm";
import { ReconfirmDialog } from "../components/ReconfirmDialog";
import { MyDevicesSetting } from "../settings/MyDevicesSetting";

/** The box as a password manager and the keyboard meet it. `fireEvent` answers false when a handler stopped the event. */
function expectPasswordBox(box: HTMLElement, autoComplete: "current-password" | "new-password") {
  expect(box.getAttribute("type")).toBe("password");
  expect(box.getAttribute("autocomplete")).toBe(autoComplete);
  expect((box as HTMLInputElement).readOnly).toBe(false);
  expect(fireEvent.paste(box, { clipboardData: { getData: () => "from a password manager" } })).toBe(true);
  expect(fireEvent.keyDown(box, { key: "v", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(box, { key: "v", metaKey: true })).toBe(true);
}

describe("password boxes", () => {
  it("sign-in and sign-up hide the password, let a password manager fill it and let it be pasted", () => {
    render(<LoginForm refetch={() => {}} />);
    expectPasswordBox(screen.getByLabelText("Password"), "current-password");
    expect(screen.getByLabelText("Email").getAttribute("autocomplete")).toBe("email");
    fireEvent.click(screen.getByText("No account? Sign up"));
    expectPasswordBox(screen.getByLabelText("Password"), "new-password");
  });

  it("confirming with the password hides it, lets a password manager fill it and lets it be pasted", () => {
    render(<ReconfirmDialog purpose="snapshot_export" title="Confirm" explanation={null} confirmLabel="Go" withoutPassword={false} onProof={() => {}} onClose={() => {}} />);
    expectPasswordBox(screen.getByLabelText("Your password, to confirm that it is you"), "current-password");
  });

  it("removing a device with the server's password hides it, lets a password manager fill it and lets it be pasted", async () => {
    render(<MyDevicesSetting />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Remove this device…" }));
    expectPasswordBox(await screen.findByLabelText("Password"), "current-password");
  });
});
