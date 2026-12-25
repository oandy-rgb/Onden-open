// The AI panel's answer (AiAnswer) draws what the AI is told Onden draws: a steps block is a player, its text stays
// untrusted, a half-written figure is code and a broken diagram keeps its source on screen.
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ANSWER_FORMS } from "../../../backend/src/services/harness/answerForms";
import { AiAnswer } from "../components/markdownSurfaces";
import { unclosedFiguresAsCode } from "../lib/aiAnswerFences";

const drawDiagram = vi.hoisted(() => vi.fn());
vi.mock("../lib/drawDiagram", () => ({ drawDiagram }));

const drawn = (markdown: string) => render(<AiAnswer nodes={[]}>{markdown}</AiAnswer>).container;

const STEPS = "````steps\n## Start\n```js\nlet i = 0;\n```\n## Next\n```js\ni++;\n```\n````\n";

describe("AiAnswer with a steps block", () => {
  it("gives a player", async () => {
    const root = drawn(STEPS);
    await waitFor(() => expect(root.querySelector(".md-steps.is-player .md-steps-bar")).not.toBeNull());
    expect(root.querySelectorAll(".md-step")).toHaveLength(2);
  });

  it("takes the picture of every step of the example the AI is given to be drawn", async () => {
    drawDiagram.mockResolvedValue(null); // not drawn: each diagram then shows the source it was given
    const root = drawn(/````steps\n[\s\S]*?\n````/.exec(ANSWER_FORMS)![0]);
    await waitFor(() => expect([...root.querySelectorAll(".md-step")].map((step) => step.querySelector(".md-mermaid-source")?.textContent)).toEqual([
      "flowchart LR\n  a[3] --> b[8]", "flowchart LR\n  a[3] --> n[5] --> b[8]",
    ]));
  });

  it("gives text only for raw HTML inside it", async () => {
    const root = drawn("````steps\n<script>x()</script>\n\n## <img src=x onerror=x()>\n<script>y()</script> <img src=y onerror=y()>\n````\n");
    await waitFor(() => expect(root.querySelector(".md-steps.is-player")).not.toBeNull());
    expect(root.querySelector("script, img, [onerror]")).toBeNull();
    expect(root.textContent).toContain("<script>y()</script>");
  });
});

describe("AiAnswer while a figure is still being written", () => {
  it.each([
    "```mermaid\ngraph LR\n  A --",
    "````steps\n## Start\n```js\nlet i = 0;\n```\n",
    "- item\n\n      ```mermaid\n      graph",
    "> ```mermaid\n> graph",
    "```mermaid\r\ngraph LR\r\n  A --",
  ])("shows it as code: %j", (half) => {
    drawDiagram.mockClear();
    const root = drawn(half);
    expect(root.querySelector("pre code")).not.toBeNull();
    expect(root.querySelector(".md-mermaid, .md-mermaid-error, .md-steps")).toBeNull();
    expect(drawDiagram).not.toHaveBeenCalled();
  });

  it("sees the fence of a block whose lines end with CRLF", () => {
    expect(unclosedFiguresAsCode("words\r\n```mermaid\r\ngraph LR\r\n  A --")).toBe("words\n```text\ngraph LR\n  A --");
    expect(unclosedFiguresAsCode("````steps\r\n## Start\r\n")).toContain("````text");
    const closed = "```mermaid\r\ngraph LR\r\n```\r\n";
    expect(unclosedFiguresAsCode(closed)).toBe(closed);
  });

  it.each([
    ["a name with a dot", "```explainer.v1\nsay(1)"],
    ["a name with braces", "```explainer{x}\nsay(1)"],
    ["after a quote whose fence was never closed", "> ```\n\n```explainer\nsay(1)"],
    ["after a list item whose fence was never closed", "- ```\n\n```explainer\nsay(1)"],
  ])("reads an unclosed block as the renderer does: %s", (_name, text) => {
    expect(unclosedFiguresAsCode(text).split("\n").at(-2)).toBe("```text");
  });

  it("leaves closed blocks and other code as they are", () => {
    for (const text of [STEPS, "```mermaid\ngraph LR\n```", "```js\nlet", "words"]) expect(unclosedFiguresAsCode(text)).toBe(text);
  });
});

describe("AiAnswer with a diagram that cannot be drawn", () => {
  it("shows the source under the error sentence", async () => {
    drawDiagram.mockResolvedValue(null);
    const root = drawn("before\n\n```mermaid\ngraph LR\n  A -->\n```\n\nafter");
    await waitFor(() => expect(root.querySelector(".md-mermaid-error")).not.toBeNull());
    expect(root.querySelector(".md-mermaid-error + code")?.textContent).toBe("graph LR\n  A -->");
    expect(root.textContent).toContain("after");
  });
});

describe("the theme a diagram is first drawn with", () => {
  it("is the dark one on a dark page, with no light pass before it", async () => {
    drawDiagram.mockClear();
    drawDiagram.mockResolvedValue(null);
    document.documentElement.setAttribute("data-theme", "dark");
    try {
      drawn("```mermaid\ngraph LR\n```");
      await waitFor(() => expect(drawDiagram).toHaveBeenCalled());
      expect(drawDiagram.mock.calls.map((c) => (c[1] as { theme: string }).theme)).toEqual(["dark"]);
    } finally {
      document.documentElement.removeAttribute("data-theme");
    }
  });
});
