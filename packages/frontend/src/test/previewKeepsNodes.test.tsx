// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import MarkdownRenderer from "../components/MarkdownRenderer";

afterEach(cleanup);

// The stand-in draws anything but "broken".
vi.mock("../lib/drawDiagram", () => ({
  drawDiagram: async (code: string) => (code.includes("broken") ? Promise.reject(new Error("bad")) : document.createElementNS("http://www.w3.org/2000/svg", "svg")),
}));

// The workspace re-renders the preview with a new note list and new handlers whenever anything syncs. What is drawn must
// stay the same elements: a replaced link drops the keyboard's focus.
it("keeps a focused link when the note is drawn again with a new note list and new handlers", () => {
  const draw = () => <MarkdownRenderer nodes={[]} onNavigate={() => {}} onToggleTask={() => {}}>{"[lead](https://example.com/) then [[Other]]"}</MarkdownRenderer>;
  const view = render(draw());
  for (const [role, name] of [["link", "lead"], ["button", "Other"]] as const) {
    const link = screen.getByRole(role, { name });
    link.focus();
    view.rerender(draw());
    expect(screen.getByRole(role, { name })).toBe(link);
    expect(document.activeElement).toBe(link);
  }
});

// What a block remembers ("this cannot be drawn", "Play was pressed") belongs to what it was said about. The pane's
// preview is reused from one note to the next.
const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const OTHER_VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const note = (id: string, text: string) => <MarkdownRenderer from={{ id, space_id: "s" }} nodes={[]}>{text}</MarkdownRenderer>;
const diagram = (body: string) => "```mermaid\n" + body + "\n```";
const play = () => fireEvent.click(document.querySelector("a.md-lite-link")!);

it.each([["another note", "b"], ["the same note, now mended", "a"]])("draws a good diagram after a broken one: %s", async (_label, id) => {
  const view = render(note("a", diagram("broken")));
  await screen.findByText("This diagram can't be drawn.");
  view.rerender(note(id, diagram("graph TD; A-->B")));
  await vi.waitFor(() => expect(view.container.querySelector(".md-mermaid svg")).not.toBeNull());
  expect(screen.queryByText("This diagram can't be drawn.")).toBeNull();
});

it("does not carry a pressed Play to another note", () => {
  const view = render(note("a", VIDEO));
  play();
  expect(view.container.querySelector("iframe")).not.toBeNull();
  view.rerender(note("b", VIDEO));
  expect(view.container.querySelector("iframe")).toBeNull();
});

it("does not carry a pressed Play to another video where there is no note to tell them apart (a feed article)", () => {
  const view = render(<MarkdownRenderer>{VIDEO}</MarkdownRenderer>);
  play();
  view.rerender(<MarkdownRenderer>{OTHER_VIDEO}</MarkdownRenderer>);
  expect(view.container.querySelector("iframe")).toBeNull();
});
