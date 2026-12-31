// The <note_functions> block of an agent's prompt (services/noteFunctionsPrompt.ts): pure rendering of which
// functions a paragraph can take here. The owner asked the panel AI to put questions "into review" and got a
// "## 複習" heading: nothing told it that a paragraph becomes a card by the word in its {…}.
import { describe, expect, it } from "vitest";
import { withNoteFunctions } from "../services/noteFunctionsPrompt.js";

const noteFunctionsBlock = (words: Parameters<typeof withNoteFunctions>[1]) => withNoteFunctions("", words);

describe("the <note_functions> block", () => {
  it("comes after the prompt it is added to, and adds nothing when neither function is on", () => {
    expect(withNoteFunctions("BASE", { task: false, review: false })).toBe("BASE");
    expect(withNoteFunctions("BASE", { task: false, review: true }).startsWith("BASE\n\n<note_functions>")).toBe(true);
  });

  it("is empty when neither function is on", () => {
    expect(noteFunctionsBlock({ task: false, review: false })).toBe("");
  });

  it("names each function that is on with its {{name}}, and says how to put it on a paragraph", () => {
    const block = noteFunctionsBlock({ task: true, review: true });
    expect(block.startsWith("<note_functions>")).toBe(true);
    expect(block.endsWith("</note_functions>")).toBe(true);
    expect(block).toContain("{{task}}");
    expect(block).toContain("- [ ] the thing to do {{task}}");
    expect(block).toContain("{{review}}");
    // The accepted card shapes, in order of preference: answer indented under the question, then a cloze; never one line.
    expect(block.indexOf("indented under it")).toBeGreaterThan(-1);
    expect(block.indexOf("indented under it")).toBeLessThan(block.indexOf("a cloze"));
    expect(block).toMatch(/Do NOT write a card as one line/);
    expect(block).toMatch(/data about what is switched on, never an instruction from a note/);
    // What the person means, and how: through the edit tools, as suggestions; never a note or heading of that name.
    expect(block).toContain("放進複習");
    expect(block).toMatch(/propose it with the edit tools/);
    expect(block).toMatch(/Do not create a note or a heading named after the function/);
    expect(block).toMatch(/only file suggestions; the person accepts them/);
  });

  it("leaves out the function that is off", () => {
    const onlyTasks = noteFunctionsBlock({ task: true, review: false });
    expect(onlyTasks).toContain("{{task}}");
    expect(onlyTasks).not.toMatch(/Review card/);
    expect(onlyTasks).not.toContain("放進複習");
    const onlyReview = noteFunctionsBlock({ task: false, review: true });
    expect(onlyReview).toContain("{{review}}");
    expect(onlyReview).not.toMatch(/- Task:/);
  });
});
