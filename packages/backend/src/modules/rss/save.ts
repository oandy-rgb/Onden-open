// Saving a staged article as a note (POST /api/rss/items/:id/save, moved
// from routes.ts, depth audit D13). The note goes where the person chose (a
// destination: tags + an optional parent note) or, when they just tap 存, to
// the source's save default (destination.ts), with the article's identity
// attributes — one event transaction. A saved article is ONE NOTE PER PERSON
// (owner decision 2026-11-18, docs/decisions-modules.md): a note the reader can
// already read that is this article's save (savedNotes.ts) is the answer and
// saving opens it; otherwise the reader gets a note of their own, whose id is
// derived from the space, the feed and the article (derivedIdName.rssSavedNote)
// so two devices saving offline make the same note. An article whose saved note
// is in the trash gets that note back when saved again.

import { randomUUID } from "node:crypto";
import { derivedIdName } from "@onden/markdown";
import { db } from "../../dbKysely.js";
import type { ActorCtx } from "../../types.js";
import { attachTagInTx } from "../../services/tagMembershipWrites.js";
import { createNote, NoteCreateError } from "../../services/noteCreate.js";
import { recordAttributeChange } from "../../services/attributeChange.js";
import { PERSON_SOURCE } from "../../spine/attributeSource.js";
import { mutatePersonal } from "../../spine/mutate.js";
import { assertAuthority, AuthorityError } from "../../spine/authority.js";
import { ScopeError } from "../../spine/toolScope.js";
import { K, findSource } from "./sources.js";
import { assertDestination, saveDefaults, DestinationError, type Destination } from "./destination.js";
import { htmlToMarkdown } from "./htmlToMarkdown.js";
import { markSeen } from "./staging.js";
import { findSavedNote } from "./savedNotes.js";
import { newIdFor } from "../../services/derivedIds.js";
import { whereNewNoteLands } from "../../services/spaces.js";
import { undeleteNode } from "../../services/nodeTrash.js";
import { gateItem } from "./items.js";
import { clampNoteTitle, noteSizeProblem } from "@onden/markdown";

/** Save staging item `id` as a note (`requestedNodeId`: a client-minted id,
 *  for an offline replay) at `destination`, or at the source's save default
 *  when it is left out. A chosen destination is checked first (422
 *  unknown_tag / parent_not_found / parent_not_a_note) and every chosen tag
 *  must be one the person may apply (403 otherwise); a default tag they may
 *  not apply is skipped instead, as source tags always were. Answers the
 *  status and body to send: 201 created (with where it went), 200 already
 *  saved (with its note), 200 `restored` (its note was in the trash and came
 *  back; the requested id is not used), 404 / 410 for the item, its subscription or a parent
 *  they cannot write under, 409 when the requested id is another note's,
 *  413 `too_large` when the article is over the note body cap
 *  (services/noteSize.ts; never cut). A feed title over the note title cap
 *  is cut (`title_truncated`). */
export async function saveItem(
  actor: ActorCtx, workspaceId: string, id: string, requestedNodeId: string | undefined,
  destination?: Destination,
): Promise<{ status: 200 | 201 | 404 | 409 | 410 | 413 | 422; body: Record<string, unknown> }> {
  const gated = await gateItem(actor, workspaceId, id);
  if (!gated.ok) return { status: gated.status, body: { error: gated.error } };
  const row = gated.row;
  if (row.saved_node_id) return { status: 200, body: { id: row.id, node_id: row.saved_node_id, already_saved: true } };
  const markdown = htmlToMarkdown(row.body ?? "", row.url);
  if (noteSizeProblem({ markdown }) === "too_large") return { status: 413, body: { error: "too_large", detail: "article exceeds the note size limit" } };
  const title = clampNoteTitle(row.title);
  const applied: string[] = [];

  const source = await findSource(workspaceId, { id: row.subscription_id });
  const chosen = destination !== undefined;
  if (destination) {
    try {
      await assertDestination(workspaceId, destination);
    } catch (error) {
      if (error instanceof DestinationError) return { status: 422, body: { error: error.code, detail: error.message } };
      throw error;
    }
  }
  const dest: Destination = destination
    ?? (source ? (await saveDefaults(actor, workspaceId, [source])).get(source.id)! : { tagIds: [], parentId: null });
  const tagIds = [...new Set(dest.tagIds)];

  // services/noteCreate.ts checks the parent is readable and writable for the
  // current actor, under the event lock together with the create.
  try {
    const outcome = await mutatePersonal({ actor, workspaceId, apply: async ({ actor }) => { // the actor re-read under the lock
      // Under the event lock: a concurrent save of this article has committed or waits.
      // The reader's own save (or a readable one in a shared space) is the answer; a note
      // they cannot read is not theirs and never named. Their trashed save comes back (the
      // undo path: same id and body) instead of a second note.
      const saved = await findSavedNote(actor, workspaceId, row, { restorable: true });
      if (saved?.live) return { already: saved.id };
      if (saved) {
        await undeleteNode(actor, workspaceId, saved.id, { uiContext: "rss.save" });
        await markSeen([id], actor.id, true);
        return { restored: saved.id };
      }
      // A client-minted id is accepted when it is free. The lookup above already found the
      // note of an attempt that died between the create and the response (it carries this
      // article's identity), so an id that exists now is some other note's (or another
      // person's save, which is not named): the client must mint a new one.
      if (requestedNodeId && await db.selectFrom("content_nodes").select("id").where("id", "=", requestedNodeId).executeTakeFirst()) return { conflict: true as const };
      // Without one: the id the article's save has in the space it will be made in, so two
      // devices of one person that save offline make the same note. A random one only when
      // that id is taken by another note (newIdFor) or the space cannot be known (a token).
      const space = await whereNewNoteLands(actor, workspaceId, dest.parentId);
      const derived = !requestedNodeId && space
        ? await newIdFor("content_nodes", derivedIdName.rssSavedNote(space, row.subscription_id, row.guid)) : undefined;
      const nodeId = requestedNodeId ?? derived ?? randomUUID();
      await createNote({
        actor, workspaceId, id: nodeId, title, markdown,
        sourceType: "rss", parentId: dest.parentId,
        event: {
          uiContext: "rss.save",
          payload: {
            subscription_id: row.subscription_id, rss_url: row.url, rss_guid: row.guid,
            destination: { tag_ids: tagIds, parent_id: dest.parentId, chosen },
          },
        },
        // Embed at save, not at ingest, and only when the feed asks: compute
        // belongs to what you CHOSE.
        index: source?.embed === true,
        within: async ({ nodeId: savedId, eventId, current }) => {
          const attrs: Array<[string, string]> = [
            [K.guid, row.guid],
            [K.source, row.subscription_id],
          ];
          if (row.url) attrs.push([K.itemUrl, row.url]);
          if (row.published_at) attrs.push([K.publishedAt, new Date(row.published_at).toISOString()]);
          for (const [key, value] of attrs) {
            await recordAttributeChange({
              workspaceId, nodeId: savedId, key, actor, next: { value, source: PERSON_SOURCE }, rule: "always",
              authority: { kind: "cascade" }, uiContext: "rss.save",
            });
          }
          for (const tagId of tagIds) {
            // A chosen tag must be one this reader may apply (the refusal fails
            // the save); a default tag they may not apply is skipped instead.
            try {
              await assertAuthority(current, { kind: "tag_membership", nodeId: savedId, tagId, op: "apply" });
            } catch (error) {
              if (!chosen && (error instanceof AuthorityError || error instanceof ScopeError)) continue;
              throw error;
            }
            await attachTagInTx({ workspaceId, nodeId: savedId, tagId, actor, causeEventId: eventId });
            applied.push(tagId);
          }
          await markSeen([id], actor.id, true);
        },
      });
      return { created: nodeId };
    } });
    if ("conflict" in outcome) return { status: 409, body: { error: "node id is taken; mint a new one" } };
    if ("restored" in outcome) return { status: 200, body: { id: row.id, node_id: outcome.restored, restored: true } };
    if ("already" in outcome) return { status: 200, body: { id: row.id, node_id: outcome.already, already_saved: true } };
    return { status: 201, body: { id: row.id, node_id: outcome.created, parent_id: dest.parentId, tag_ids: applied, ...(title !== row.title ? { title_truncated: true } : {}) } };
  } catch (error) {
    if (error instanceof NoteCreateError) return { status: 404, body: { error: "parent note not found" } };
    throw error;
  }
}
