// The AI is told what Onden draws (answerForms.ts), in the instructions whose answer is drawn as Markdown and
// nowhere else: a text skill's output replaces the person's own text.
import { describe, expect, it } from "vitest";
import { ANSWER_FORMS, answerForms } from "../services/harness/answerForms.js";
import { BUILTIN_SKILLS } from "../services/harness/builtinSkills.js";

const DRAWN = ["ask", "outline", "mention", "panelChat"];
// A slide shows a program as source, so an outline is not told about explainers.
const RUNS_PROGRAMS = ["ask", "mention", "panelChat"];
const times = (text: string, part: string) => text.split(part).length - 1;

describe("what the AI is told Onden draws", () => {
  it.each(BUILTIN_SKILLS.map((s) => [s.id, s] as const))("%s", (id, skill) => {
    expect(times(skill.system(false), ANSWER_FORMS)).toBe(DRAWN.includes(id) ? 1 : 0);
    expect(skill.system(false)).not.toContain("explainer");
    // With the module on, the only difference is the explainer text, after the other forms.
    const added = RUNS_PROGRAMS.includes(id) ? answerForms(true).slice(ANSWER_FORMS.length) : "";
    expect(skill.system(true)).toBe(skill.system(false) + added);
  });

  it("names each form once, with the fence a steps block needs", () => {
    for (const form of ["```mermaid", "````steps", "table", "a formula", "callout", "code:"]) {
      expect(times(ANSWER_FORMS, form), form).toBe(1);
    }
    expect(ANSWER_FORMS).toContain("plain words");
  });
});
