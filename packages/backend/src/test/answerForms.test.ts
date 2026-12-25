// The AI is told what Onden draws (answerForms.ts), in the instructions whose answer is drawn as Markdown and
// nowhere else: a text skill's output replaces the person's own text.
import { parseSteps } from "@onden/markdown";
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
    // The module changes only what is said about explainers, after the other forms: how to write one, or where to turn them on.
    for (const on of [true, false]) {
      const said = answerForms(on).slice(ANSWER_FORMS.length);
      expect(times(skill.system(on), said)).toBe(RUNS_PROGRAMS.includes(id) ? 1 : 0);
      expect(skill.system(on)).not.toContain(answerForms(!on).slice(ANSWER_FORMS.length));
    }
  });

  it("with explainers off, says where to turn them on and not how to write one", () => {
    expect(answerForms(false)).toContain("設定 › 功能 › 互動講解");
    expect(answerForms(false)).toContain("要由管理員打開"); // the switch refuses everyone else
    expect(answerForms(false)).not.toContain("```explainer");
  });

  it("shows a steps block whose every step has a picture", () => {
    const block = /````steps\n([\s\S]*?)\n````/.exec(ANSWER_FORMS)?.[1] ?? "";
    const { steps } = parseSteps(block);
    expect(steps.length).toBeGreaterThan(1);
    for (const step of steps) expect(step.body).toMatch(/^```mermaid\n[\s\S]+\n```$/);
  });

  it("names each form once, with the fence a steps block needs", () => {
    for (const form of ["a ```mermaid diagram", "````steps", "table", "a formula", "callout", "code:"]) {
      expect(times(ANSWER_FORMS, form), form).toBe(1);
    }
    expect(ANSWER_FORMS).toContain("plain words");
  });
});
