// updateNode's one-paragraph forms (`append`, `replace_paragraph`) as the whole-body edit they stand for, made on the note
// as it is now: the text that was read is the base, so nothing else in the note is written.

import { splitParagraphs } from "@onden/markdown";
import { NodeUpdateError } from "../nodeUpdate.js";

type ParagraphEdit = { append?: string; replace_paragraph?: { old: string; new: string } };

export function editedBody(current: string, edit: ParagraphEdit): string {
  if (edit.append !== undefined) {
    const kept = current.replace(/\s+$/, ""), added = edit.append.replace(/\s+$/, "");
    // The note already ends with exactly these paragraphs: a call sent again after its answer was lost adds nothing.
    if (kept === added || kept.endsWith(`\n\n${added}`)) return current;
    return `${kept}${kept ? "\n\n" : ""}${added}${current.endsWith("\n") ? "\n" : ""}`;
  }
  const { old, new: next } = edit.replace_paragraph!;
  const found = splitParagraphs(current).filter((p) => p.text === old || p.body === old);
  if (found.length !== 1) {
    throw new NodeUpdateError(found.length === 0
      ? "replace_paragraph: the note has no paragraph reading exactly `old`. Call getNode again and send one paragraph as it is now."
      : "replace_paragraph: more than one paragraph reads `old`. Send the whole body with markdown and base_markdown instead.", 409);
  }
  const [p] = found as [ReturnType<typeof splitParagraphs>[number]];
  // A paragraph named without its `^id` keeps it.
  const end = p.text === old ? p.end : p.bodyEnd;
  const after = next === "" ? current.slice(p.end).replace(/^(?:\r?\n)+/, "") : current.slice(end);
  return current.slice(0, p.start) + next + after;
}
