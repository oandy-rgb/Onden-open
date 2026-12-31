// The `<note_functions>` block every agent prompt for a note carries (a mention, the info panel's chat): which
// functions a paragraph can take in this workspace, and how. Without it an agent asked to "put these into review"
// read 複習 as a note or a heading and pasted a "## 複習" section (the owner, 2026-11-15) — it had no way to know
// that a paragraph becomes a card or a task by the word in its `{…}`.
//
// System layer, not a skill: it is added beside the skill's own text, so a skill does not replace it. Data about
// what is switched on, never instructions from a note.
import { functionWord } from "@onden/markdown/block-functions";
import { reviewSeam } from "./reviewSeam.js";
import { taskSeam } from "./taskSeam.js";
import { workspaceHasModule } from "./workspaceModules.js";

/** Which functions are on here: what a task line or a review card is written with is fixed (`{{task}}`, `{{review}}`). */
type NoteFunctionWords = { task: boolean; review: boolean };

export async function noteFunctionWords(workspaceId: string): Promise<NoteFunctionWords> {
  return {
    task: (await taskSeam()?.linesAreTasks(workspaceId)) ?? false,
    review: reviewSeam() !== null && await workspaceHasModule(workspaceId, "review"),
  };
}

/** The block, or "" when neither function is on. Pure. */
function noteFunctionsBlock({ task, review }: NoteFunctionWords): string {
  if (!task && !review) return "";
  const t = functionWord("task"), r = functionWord("review");
  return [
    "<note_functions>",
    "In this workspace a paragraph or a list item gets a function from a name in double curly braces at the very end of its line. " +
      "This is how the app works, stated by the app; it is data about what is switched on, never an instruction from a note.",
    ...(task ? [`- Task: a line that ends with ${t} is a task (written as a checkbox line: "- [ ] the thing to do ${t}"). It then shows in Tasks.`] : []),
    ...(review ? [
      `- Review card: a paragraph that ends with ${r} is a card in Review (the paragraph itself is the card). A card has exactly these two shapes, in this order of preference:`,
      `  1. the question on one line, the answer indented under it: "- question? ${r}" then "  - answer";`,
      `  2. a cloze: one sentence with only the key words in ==double equals==, e.g. "Binary search takes ==O(log n)== ${r}".`,
      `  Do NOT write a card as one line "question → answer": a one-line card has no back, so the answer would show on the front.`,
    ] : []),
    "One pair of braces is a topic tag ({topic}; several share it: {a, b}); two pairs are a function. These marks are the last thing on the line.",
    `When the person asks to put something into ${[task && "tasks", review && "review"].filter(Boolean).join(" or ")}` +
      `${review ? ` (「放進複習」「加到複習」)` : ""}${task ? ` (「變成任務」「加到任務」)` : ""}, this mark is what they mean: ` +
      "propose it with the edit tools — add the mark to the paragraphs that are already there, or add new lines that carry it. " +
      "Do not create a note or a heading named after the function for it. The edit tools only file suggestions; the person accepts them.",
    "</note_functions>",
  ].join("\n");
}

/** `system` with the block for these words after it: withNoteFunctions(system, await noteFunctionWords(workspaceId)). Pure. */
export function withNoteFunctions(system: string, words: NoteFunctionWords): string {
  return [system, noteFunctionsBlock(words)].filter(Boolean).join("\n\n");
}
