// With a finger or pen, a double tap selects a word and a tap beside a selection lets it go: neither may swap the preview for the
// editor, which would take the selected text away. In a real browser: e2e/fullstack/mobilePreviewSelect.spec.ts.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";
import OverviewPreview from "../components/OverviewPreview";

afterEach(() => window.getSelection()?.removeAllRanges());

function preview() {
  const onRequestEdit = vi.fn();
  const { container } = render(<OverviewPreview draft="alpha bravo" nodes={[]} onOpenWikilink={vi.fn()} onRequestEdit={onRequestEdit} />);
  const article = container.querySelector("article")!, text = container.querySelector("p")!;
  const fire = (on: Element, type: string, pointerType?: string) =>
    on.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), pointerType ? { pointerType } : {}));
  return { onRequestEdit, article, text, fire };
}

describe("OverviewPreview: which gesture asks for the editor", () => {
  it.each([["touch", 0], ["pen", 0], ["mouse", 1]])("a double press on text with %s: %i", (pointerType, times) => {
    const { onRequestEdit, text, fire } = preview();
    fire(text, "pointerdown", pointerType);
    fire(text, "dblclick");
    expect(onRequestEdit).toHaveBeenCalledTimes(times);
  });

  it("a tap on blank space edits, but not the tap that lets a selection go", () => {
    const { onRequestEdit, article, text, fire } = preview();
    window.getSelection()!.selectAllChildren(text);
    fire(article, "pointerdown", "touch");
    window.getSelection()!.removeAllRanges(); // the browser drops it before the click
    fire(article, "click");
    expect(onRequestEdit).not.toHaveBeenCalled();
    fire(article, "click"); // no press before it: a screen reader's
    expect(onRequestEdit).toHaveBeenCalledTimes(1);
    fire(article, "pointerdown", "touch");
    fire(article, "click");
    expect(onRequestEdit).toHaveBeenCalledTimes(2);
  });
});
