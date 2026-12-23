import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReviewCard } from "./markdownSurfaces";
import type { WikilinkNode } from "../lib/wikilinks";

afterEach(cleanup);

const source = { id: "n-os", title: "作業系統 W9 虛擬記憶體", slug: "os-w9", space_id: null, deleted_at: null } as unknown as WikilinkNode;
const answer = "答案\n\n— [[作業系統 W9 虛擬記憶體]]\n";

describe("a review card's source line", () => {
  it("opens the note it names", () => {
    const open = vi.fn();
    render(<ReviewCard nodes={[source]} onNavigate={open}>{answer}</ReviewCard>);
    fireEvent.click(screen.getByText("作業系統 W9 虛擬記憶體"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]![1]).toBe("n-os");
  });

  it("stays plain words where no note list is given", () => {
    const { container } = render(<ReviewCard>{answer}</ReviewCard>);
    expect(container.textContent).toContain("作業系統 W9 虛擬記憶體");
    expect(container.textContent).not.toContain("[[");
    expect(container.querySelector("a, button, [role=link]")).toBeNull();
  });
});
