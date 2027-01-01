import { z } from "zod";
import { NODE_TITLE_MAX } from "../../utils.js";

// updateNode and suggestEdit take the same edit (updateNode also one paragraph of it). REST and tools share the complete edit operation, dry run included
// (services/nodeUpdate.ts): the tool exposes only the title/body subset, with
// the same size caps as REST (the body's is
// updateNode's, noteSize.ts: it depends on the body being replaced). Dry-run is an authorized preview, not a reservation.
//
// A body write is three-way, as the app's editors are (D87): the agent sends
// the markdown it read (getNode) as base_markdown, so lines someone else
// changed since then survive. Without a base the tool would replace the whole
// body with a copy that may be minutes old and silently drop those edits, so
// a body without a base is refused (invalid_args) instead of guessed at.
const wholeEdit = {
  id: z.string().uuid().describe("The note's id."),
  title: z.string().min(1).max(NODE_TITLE_MAX).optional().describe("The new title. Send title, markdown, or both."),
  markdown: z.string().optional().describe("The whole new body, in Markdown. Needs base_markdown."),
  base_markdown: z.string().optional().describe("The markdown exactly as getNode returned it, so later edits by others are kept."),
};
const NEEDS_BASE = {
  message: "markdown needs base_markdown: call getNode and pass the markdown it returned, " +
    "unchanged, as base_markdown, so edits made since you read the note are kept",
  path: ["base_markdown"],
};
const hasBase = (v: { markdown?: string; base_markdown?: string }) => v.markdown === undefined || v.base_markdown !== undefined;

export const EditArgs = z.object(wholeEdit).refine(
  (v) => v.title !== undefined || v.markdown !== undefined,
  { message: "must provide title or markdown" },
).refine(hasBase, NEEDS_BASE);

/** EditArgs, or one paragraph of the body in place of the whole (services/agentTools/updateNode.ts). */
export const UpdateArgs = z.object({
  ...wholeEdit,
  append: z.string().min(1).optional().describe("Add this at the end of the note, instead of markdown. Write long text this way, a paragraph or section per call. Nothing is added when the note already ends with exactly this."),
  replace_paragraph: z.object({
    old: z.string().min(1).describe("One paragraph of the note exactly as getNode returned it."),
    new: z.string().describe("What it becomes (empty: remove it)."),
  }).strict().optional().describe("Change just one paragraph, instead of markdown."),
}).refine(
  (v) => v.title !== undefined || v.markdown !== undefined || v.append !== undefined || v.replace_paragraph !== undefined,
  { message: "must provide title, markdown, append or replace_paragraph" },
).refine(
  (v) => [v.markdown, v.append, v.replace_paragraph].filter((x) => x !== undefined).length <= 1,
  { message: "send only one of markdown, append and replace_paragraph" },
).refine(hasBase, NEEDS_BASE);
