import type { z } from "zod";
import { NodeUpdateError, updateNode as saveNode } from "../nodeUpdate.js";
import type { BodyConflict } from "../eventLog/index.js";
import type { AgentTool } from "./types.js";
import { UpdateArgs as Args } from "./editArgs.js";
import { editedBody } from "./paragraphEdit.js";
import { writeBesidePeople } from "../aiBesidePeople.js";
import type { Edit } from "../spareTyping.js";
import { cardAdvice } from "./cardAdvice.js";
import { writesNoteDirectly } from "../../spine/aiWrite.js";
import { OutsideContentError } from "../../spine/toolScope.js";
import { suggestEdit, type SuggestEditResult } from "./suggestEdit.js";

type UpdateNodeResult = {
  id: string;
  slug: string;
  title: string;
  /** The body as saved: the next edit's base_markdown. */
  markdown: string;
  updated_at: string;
  /** The save's event; null when the note already held this text and title
   *  (nothing was written, so it is no new version). */
  event_id: string | null;
  /** Lines this agent and another writer both changed since the base. The
   *  body holds the agent's text there; the other writer's is each conflict's
   *  `current`, and BODY_CONFLICT puts it in the inbox. Empty when all merged. */
  conflicts: BodyConflict[];
  /** Present when someone was typing in a paragraph this edit changes: those changes were filed as a suggestion, not saved. */
  held_back?: { places: number; note: string };
  /** Present when this body marks a review card that has no answer: what to change (see cardAdvice.ts). */
  card_notes?: string[];
};

export const updateNode: AgentTool<z.infer<typeof Args>, UpdateNodeResult | SuggestEditResult> = {
  name: "updateNode",
  access: "write",
  description:
    "Update a node's title and/or markdown body. To change the body, send the " +
    "whole new markdown plus base_markdown: the markdown exactly as getNode " +
    "returned it (required with markdown). Edits others made since you read it " +
    "are merged in; lines both of you changed are listed in `conflicts` (your " +
    "text is kept there, theirs is in `current` and in the inbox) — check them. " +
    "The result's markdown is the saved body, the base_markdown for your next " +
    "edit. Writing something long, save it as you go: `append` one paragraph or section per call, or change one with " +
    "`replace_paragraph`; the person sees each as it lands. A paragraph someone is typing in is not changed: your change " +
    "to it is filed as a suggestion and `held_back` says so. Triggers the full side-effect chain (version capture, wikilink + " +
    "block-id sync, attribute dispatcher). You need edit rights in the note's space. " +
    "Where you are set to suggest edits (listSpaces says which spaces), the note is NOT changed: the edit is saved as a " +
    "suggestion the user accepts place by place, and the result says so. The same happens, wherever you are, to an edit that adds " +
    "a picture, video or embed from outside Onden that the note did not have, or that adds, removes or changes a {{skill}} or {{memory}} paragraph.",
  inputSchema: Args,
  async handler(args, ctx) {
    const { actor, workspaceId, dryRun } = ctx;
    const oneParagraph = args.append !== undefined || args.replace_paragraph !== undefined;
    const sendWhole = (why: string) => new NodeUpdateError(`${why} Send the whole note with markdown and base_markdown: it is saved as a suggestion.`, 409);
    // In a space where this AI only suggests, the same edit is filed for review.
    if (!(await writesNoteDirectly(actor, args.id))) {
      if (oneParagraph) throw sendWhole("You suggest edits here, and append and replace_paragraph only write.");
      return suggestEdit.handler(args, ctx);
    }
    let saved: Awaited<ReturnType<typeof saveNode>>;
    let held = 0;
    let base = args.base_markdown ?? "";
    try {
      const save = (edit: Edit | null) => saveNode(workspaceId, args.id, {
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(edit ? { markdown: edit.proposed } : {}),
      }, {
        actor, source: "agent", dryRun,
        ...(edit ? { baseMarkdown: edit.base } : {}),
        // No editor session writes the agent's `^id`s, so the save does, base or not.
      });
      if (!oneParagraph && args.markdown === undefined) {
        // Only the title: no paragraph is touched, so there is nobody to keep out of the way of.
        saved = await save(null);
      } else {
        ({ saved, held } = await writeBesidePeople(workspaceId, actor, args.id, (current) =>
          oneParagraph ? { base: current, proposed: editedBody(current, args) } : { base: args.base_markdown!, proposed: args.markdown! },
        (edit) => { base = edit.base; return save(edit); }, dryRun));
      }
    } catch (error) {
      if (!(error instanceof OutsideContentError)) throw error;
      if (oneParagraph) throw sendWhole("This adds something from outside Onden or changes a {{skill}} or {{memory}} paragraph, which a person looks at first.");
      // The save rolled back whole; the same edit is filed for a person to look at.
      const filed = await suggestEdit.handler(args, ctx);
      return { ...filed, note: "saved as a suggestion, not to the note: it adds a picture, video or embed from outside Onden that the note did not have, or changes a {{skill}} or {{memory}} paragraph, and a person looks first. Do not send it again." };
    }
    const { node, eventId, bodyConflicts } = saved;
    const cardNotes = args.markdown !== undefined || oneParagraph ? await cardAdvice(workspaceId, base, node.markdown as string) : [];
    return {
      id: node.id as string, slug: node.slug as string, title: node.title as string,
      markdown: node.markdown as string,
      updated_at: dryRun ? "(dry-run)" : String(node.updated_at), event_id: eventId,
      conflicts: bodyConflicts,
      ...(held ? { held_back: { places: held, note: "someone is typing there: these changes are a suggestion for them to accept, and the rest is saved. Do not send them again." } } : {}),
      ...(cardNotes.length ? { card_notes: cardNotes } : {}),
    };
  },
};
