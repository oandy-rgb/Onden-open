// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SiteColorPicker from "./SiteColorPicker";

afterEach(cleanup);

const SEED = { accent: "#2f6b4f", paper: "#123456" };

describe("a site's own colours", () => {
  it("takes a paper text reads on, and says so instead of taking one it does not", () => {
    const onChoose = vi.fn();
    render(<SiteColorPicker seed={SEED} onChoose={onChoose} />);
    const paper = screen.getByLabelText("Paper colour");
    fireEvent.change(paper, { target: { value: "#000000" } });
    expect(onChoose).not.toHaveBeenCalled();
    screen.getByText("These colours couldn't be applied.");
    fireEvent.change(paper, { target: { value: "#eef2fa" } });
    expect(onChoose).toHaveBeenCalledWith({ accent: SEED.accent, paper: "#eef2fa" });
    expect(screen.queryByText("These colours couldn't be applied.")).toBeNull();
  });
});
