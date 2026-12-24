// BarLists moves the focus with the row once the change is drawn. A render before that (a pending effect of an earlier
// render, anything else redrawing the editor) still shows the old lists and must leave the request waiting.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Circle } from "lucide-react";
import { BarLists } from "../components/NavLayoutEditor";

afterEach(cleanup);

const row = (id: string) => ({ id, name: id, Icon: Circle });
function lists(bar: string[], more: string[]) {
  return <BarLists label="Bar" shown={bar.map(row)} more={more.map(row)} testId="lists"
    canMove={() => true} onMove={vi.fn()} onDrop={vi.fn()} onRemove={vi.fn()} onAdd={vi.fn()} onReset={vi.fn()} isDefault={false}
    removeLabel={(name) => `Remove ${name}`} addLabel={(name) => `Add ${name}`} />;
}

it("⊖ leaves the focus on the row's ⊕, also when the editor redraws before the row has left the bar", () => {
  const view = render(lists(["tasks", "graph"], []));
  const remove = screen.getByRole("button", { name: "Remove graph" });
  remove.focus();
  fireEvent.click(remove);
  view.rerender(lists(["tasks", "graph"], []));
  view.rerender(lists(["tasks"], ["graph"]));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add graph" }));
  expect(screen.getByRole("status").textContent).toBe("“graph” is in More");
});

it("a move says the new place, not the one before it", () => {
  const view = render(lists(["tasks", "graph"], []));
  const handle = screen.getByRole("button", { name: "Reorder “graph”" });
  handle.focus();
  fireEvent.keyDown(handle, { key: "ArrowUp" });
  view.rerender(lists(["tasks", "graph"], []));
  view.rerender(lists(["graph", "tasks"], []));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reorder “graph”" }));
  expect(screen.getByRole("status").textContent).toBe("“graph” is now 1 of 2 on the bar");
});
