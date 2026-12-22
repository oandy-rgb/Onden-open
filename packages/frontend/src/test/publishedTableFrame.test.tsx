// A table wider than the reading column scrolls inside its own frame on a published page, not the page.
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import MarkdownRenderer from "../components/MarkdownRenderer";

const md = "| a | b |\n| - | - |\n| 1 | 2 |\n";

describe("tables in a published page", () => {
  it("sit in a scrolling frame, and in the app's preview they do not", async () => {
    const published = render(<MarkdownRenderer profile="published">{md}</MarkdownRenderer>);
    expect(published.container.querySelector(".md-table-frame > table")).not.toBeNull();
    published.unmount();
    const app = render(<MarkdownRenderer>{md}</MarkdownRenderer>);
    expect(app.container.querySelector("table")).not.toBeNull();
    expect(app.container.querySelector(".md-table-frame")).toBeNull();
  });
});
