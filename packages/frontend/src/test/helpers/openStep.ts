// Opening the rows of a settings page whose step is closed (settings/DataRow `opens`).
import { act, fireEvent, screen } from "@testing-library/react";

/** Opens the row named `title` (waits for it: some rows load on demand). */
export async function openStep(title: string): Promise<void> {
  const row = await screen.findByRole("button", { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), expanded: false });
  act(() => { fireEvent.click(row); });
}

/** Opens every closed row that is on screen now. */
export function openSteps(): void {
  for (const row of document.querySelectorAll(".settings-data-row-open[aria-expanded='false']")) act(() => { fireEvent.click(row); });
}
