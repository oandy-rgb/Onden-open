// @vitest-environment jsdom
// Each pane keeps its own reading place per visit (hooks/usePageScrollRestore usePaneReading).
import { render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { PaneReading, usePaneReading, type ReadingPlace } from "../hooks/usePageScrollRestore";

function Pane({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  usePaneReading(ref, id, "edit");
  return <div ref={ref} data-testid="pane" />;
}
const shown = (place: ReadingPlace | null, id = "a") => <PaneReading.Provider value={place}><Pane id={id} /></PaneReading.Provider>;

describe("usePaneReading", () => {
  it("opening side by side keeps where the left pane was read to", () => {
    const view = render(shown(null));
    const pane = view.getByTestId("pane");
    pane.scrollTop = 500;
    // The second pane opens: the left gets a fresh place while still showing the same note.
    view.rerender(shown({}));
    expect(pane.scrollTop).toBe(500);
  });

  it("a new note in the pane starts at the top", () => {
    const view = render(shown({}));
    const pane = view.getByTestId("pane");
    pane.scrollTop = 500;
    view.rerender(shown({}, "b"));
    expect(pane.scrollTop).toBe(0);
  });

  it("leaving writes the place it was left at", () => {
    const place: ReadingPlace = {};
    const view = render(shown(place));
    view.getByTestId("pane").scrollTop = 320;
    view.rerender(shown({}, "b"));
    expect(place.scroll).toEqual({ view: "edit", y: 320 });
  });
});
