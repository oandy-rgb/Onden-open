import { z } from "zod";
import { AuthorityError } from "../../spine/authority.js";
import { NODE_MARKDOWN_MAX, NODE_TITLE_MAX, newNoteExtrasSchema } from "../../utils.js";
import { createNote, NoteCreateError } from "../noteCreate.js";
import { cardAdvice } from "./cardAdvice.js";
import type { AgentTool } from "./types.js";

// The agent's node-CREATE tool: the same createNote call as REST POST
// /api/nodes (human–agent parity), with the same size caps, tags and
// attributes. createNote owns every check, re-run under the workspace event
// lock for writes and dry runs alike: the parent must be readable and writable,
// the note lands in a space the caller may write (services/spaces.ts
// newNoteSpace; for a token, within its write scope with external_ai on), and
// each tag goes through the tag-apply policy (a refusal fails the whole create).
// The NODE_CREATED event, the derived state, the tags and the attributes commit
// together.
//
// Creating a node is REVERSIBLE (soft-delete / inbox reject), so it stays
// apply-then-review like every other agent write — no approve-before-apply gate.

const Args = z.object({
  title: z.string().min(1).max(NODE_TITLE_MAX).describe("The new note's title."),
  markdown: z.string().max(NODE_MARKDOWN_MAX).optional().describe("The body, in Markdown."),
  parent_id: z.string().uuid().optional().describe("Put the note under this note. It takes the parent's space."),
  // Before tag_ids existed the tool took one tag; still accepted.
  tag_id: z.string().uuid().optional().describe("One tag id. tag_ids takes several."),
  ...newNoteExtrasSchema.shape,
});

type CreateNodeResult = {
  id: string;
  slug: string;
  title: string;
  /** The space the note is in: under a parent_id, the parent's. Absent for a dry run. */
  space_id?: string;
  event_id: string;
  /** Present when the body marks a review card that has no answer: what to change (see cardAdvice.ts). */
  card_notes?: string[];
};

export const createNode: AgentTool<z.infer<typeof Args>, CreateNodeResult> = {
  name: "createNode",
  access: "write",
  description:
    "Create a new note, optionally tagged (tag_ids), with attributes, and nested " +
    "under a parent_id you can write. A note under a parent is in the parent's space " +
    "(a different space_id is refused). A top-level note goes into space_id, or the " +
    "only space you may write. Returns the new id, slug and space_id. A new note cannot carry a picture, video or embed " +
    "from outside Onden: create it without, then add that with updateNode, which saves it as a suggestion.",
  inputSchema: Args,
  async handler(args, { actor, workspaceId, dryRun }) {
    const tagIds = [...new Set([...(args.tag_id ? [args.tag_id] : []), ...(args.tag_ids ?? [])])];
    try {
      const { node, eventId } = await createNote({
        actor, workspaceId,
        title: args.title, markdown: args.markdown ?? "",
        // Agent-created nodes are 'ai'-sourced; a human using the tool is 'manual'.
        sourceType: actor.tokenScope ? "ai" : "manual",
        parentId: args.parent_id, spaceId: args.space_id,
        tagIds, attributes: args.attributes,
        event: {
          uiContext: "mcp.tool.createNode",
          txMeta: { tool_name: "createNode", token_id: actor.tokenScope?.tokenId },
        },
        dryRun,
      });
      const cardNotes = await cardAdvice(workspaceId, "", args.markdown ?? "");
      return {
        ...(cardNotes.length ? { card_notes: cardNotes } : {}),
        id: dryRun ? "(dry-run)" : node.id as string, slug: node.slug as string, title: node.title as string, event_id: eventId,
        ...("space_id" in node ? { space_id: node.space_id as string } : {}),
      };
    } catch (error) {
      if (error instanceof NoteCreateError) throw new AuthorityError("workspace", "parent is not available in this workspace");
      throw error;
    }
  },
};
