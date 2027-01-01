// An AI writing a note directly beside people (issue #3863): a paragraph someone is typing in (services/typingNow.ts) is not
// changed under them. The AI's changes to it are filed as a suggestion, everything else is saved, and the AI is told which.
// This is the one place that decides it; it runs under the workspace's event lock, on the note as it is at that moment.
//
//   writeBesidePeople(ws, actor, nodeId, editOn, save, dryRun)
//     editOn(the note as it is) → { base, proposed } (null: the body is not written)
//     → { saved: await save({ base', proposed' }), held: places filed as a suggestion (0: the whole write was saved) }
//
// `save` is the ordinary three-way save. With nobody typing it gets exactly what the AI sent.

import type { ActorCtx } from "../types.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { withIdempotencyClaim } from "../spine/idempotency.js";
import { createSuggestions, noteToSuggestOn } from "./aiSuggestions.js";
import { proposeItems } from "./aiSuggestionBlocks.js";
import { spareTyping, type Edit } from "./spareTyping.js";
import { paragraphsBeingTyped } from "./typingNow.js";

export async function writeBesidePeople<T>(
  workspaceId: string,
  actor: ActorCtx,
  nodeId: string,
  /** The edit, worked out from the note as it is now: a whole body as the AI sent it, or one paragraph of it. */
  editOn: (current: string) => Edit | null,
  save: (edit: Edit | null) => Promise<T>,
  /** A preview: nothing is filed either. */
  dryRun = false,
): Promise<{ saved: T; held: number }> {
  return withIdempotencyClaim(workspaceId, () => withEventTransaction(workspaceId, async () => {
    const current = await resolveCurrentActor(actor, workspaceId);
    const note = await noteToSuggestOn(workspaceId, current, nodeId, true);
    const edit = editOn(note.markdown);
    if (!edit) return { saved: await save(null), held: 0 };
    const busy = paragraphsBeingTyped(workspaceId, nodeId, note.markdown);
    const spared = spareTyping(edit, note.markdown, busy);
    const saved = await save(spared.save);
    if (spared.held === null) return { saved, held: 0 };
    if (dryRun) return { saved, held: proposeItems(edit.base, spared.held).length };
    const filed = await createSuggestions(workspaceId, {
      actor: current,
      proposer: { agentActorId: current.id, sessionId: current.tokenScope?.sessionId ?? null },
      nodeId,
      baseMarkdown: edit.base,
      proposedMarkdown: spared.held,
    });
    return { saved, held: filed.itemCount };
  }));
}
