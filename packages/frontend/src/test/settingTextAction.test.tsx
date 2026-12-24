// A text setting with a button of its own (the server address): beside the name there is nothing; in the step, a value
// the button refused is not taken for the one in force, which is said under it.
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SettingRow } from "../settings/SettingRenderer";
import type { SettingContext, SettingDef } from "../lib/settingsTypes";

afterEach(() => { cleanup(); localStorage.clear(); });

it("a refused value keeps its message, and the step says which one is in force", async () => {
  let inForce = "https://kept.example";
  const def: SettingDef = {
    id: "test.server", tab: "account", label: "Server address", type: "text", default: "",
    get: () => inForce, set: () => {},
    action: { label: "Save", run: async (v) => (v.includes("invalid") ? "Cannot connect" : void (inForce = v)) },
  } as SettingDef;
  const { container } = render(<SettingRow def={def} ctx={{} as SettingContext} />);
  fireEvent.click(container.querySelector(".settings-data-row-open")!);
  const field = screen.getByLabelText("Server address", { selector: "input" });
  fireEvent.change(field, { target: { value: "https://not-onden.invalid" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Cannot connect");
  expect(container.querySelector(".settings-data-row-open")!.textContent).toBe("Server address");
  expect(screen.getByText("In use: https://kept.example")).toBeTruthy();

  fireEvent.change(field, { target: { value: "https://other.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByText("Cannot connect")).toBeNull());
  await waitFor(() => expect(screen.queryByText(/^In use:/)).toBeNull());
  expect((field as HTMLInputElement).value).toBe("https://other.example");
});
