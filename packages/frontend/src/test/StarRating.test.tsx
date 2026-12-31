import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { StarRating } from "../components/attributes/StarRating";

// Rating field type: stars are a renderer over a plain number. These pin the
// number<->stars round-trip, the read-only display (table /
// gallery cells), and the interactive editor's click/clear behaviour.

describe("StarRating read-only", () => {
  it("renders max stars with `value` of them filled", () => {
    const { container } = render(<StarRating value="3" max={5} />);
    // no interactive buttons in read-only mode
    expect(container.querySelectorAll("button").length).toBe(0);
    const stars = container.querySelectorAll(".star");
    expect(stars.length).toBe(5);
    expect(container.querySelectorAll(".star--on").length).toBe(3);
  });

  it("caps the filled count at max even when the stored value overshoots", () => {
    const { container } = render(<StarRating value="99" max={5} />);
    expect(container.querySelectorAll(".star--on").length).toBe(5);
  });
});

describe("StarRating interactive", () => {
  it("saves the clicked star value", () => {
    const onSave = vi.fn();
    render(<StarRating value="" max={5} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("4 stars"));
    expect(onSave).toHaveBeenCalledWith("4");
  });

  it("clicking the current value clears it back to empty", () => {
    const onSave = vi.fn();
    render(<StarRating value="3" max={5} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("3 stars"));
    expect(onSave).toHaveBeenCalledWith("");
  });

  it("honours a custom max (e.g. 10-star scale)", () => {
    const { container } = render(<StarRating value="7" max={10} onSave={() => {}} />);
    expect(container.querySelectorAll("button.star").length).toBe(10);
  });
});
