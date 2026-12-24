// A row whose name opens a step is its name and nothing else: no value or words beside it (the value is in the step).
import "./helpers/offlineNetwork";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));

import SettingsModal from "../settings/SettingsModal";
import { resetAppState, setAppState } from "../lib/appStore";

afterEach(() => { cleanup(); localStorage.clear(); resetAppState(); });

it.each(["Account", "Data and backup"])("%s: every row that opens shows only its name", (page) => {
  setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true } }));
  render(<SettingsModal online onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} />);
  fireEvent.click(document.querySelector(`[data-tab="${page === "Account" ? "account" : "data"}"]`)!);
  const rows = [...document.querySelectorAll(".settings-content .settings-data-row-open")];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row.textContent).toBe(row.querySelector(".settings-data-row-title")!.textContent);
  expect(screen.queryByText("In use: http://localhost:3000")).toBeNull();
});
