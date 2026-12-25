// The notes changed on two devices without either seeing the other, as a person sees them (Settings › 資料與備份: listed only while there is one), and the
// person's choice of the version this device shows, which ends the conflict. Proposal: docs/architecture/proposals/own-node-transport-2026-11-22.md §4.2 item 4,
// §5.1 「有兩個版本」. The definition of a conflict and the write that ends it: spine/noteConflicts.ts.
//
// Contract:
//   listNoteConflicts(actor, ws)          → [{ note_id, title, parts, fields? }]  the live notes the actor may read that hold a conflict, by title. A body whose heads
//                                                                         merged cleanly (services/shownBody.ts kind 'merged') is no conflict and is left out
//                                                                         `fields`: the attributes in conflict, by name, with the value shown and the others
//   keepShownVersion(actor, ws, noteId, shown?)   → { kept }   `shown`: the listed note's, refused `conflict_changed` when other versions are held now                      a person (never a token or a temporary session) who may write the note keeps the version
//                                                                         this device shows; one NODE_VERSION_CHOSEN event; kept 0: there was nothing to choose
//                                                                         (no event). Not found / not readable: 404 as any note; may not write it: 403.
//                                                                         The body is kept as the text the note SHOWS (shownBodiesOf: a conflict's view holds the
//                                                                         other head's changes elsewhere, not only the winning head), so the note shows after
//                                                                         what it showed before. 409 shown_view_unplaceable when that text's paragraphs cannot
//                                                                         be found without losing one (shownBody.ts anchorsForSaveOver); nothing is written.
// Example: await keepShownVersion(actor, ws, id); // the next AI write on that note is no longer refused with sync_unit_in_conflict
import { requirePerson } from "../spine/authority.js";
import { retryWorkWaitingForAChoice } from "./outbox.js";
import { StatusError } from "../statusError.js";
import { mutate } from "../spine/mutate.js";
import type { NoteConflict, NoteConflictPart } from "@onden/contract";
import { conflictedNotes, keepShownVersions, type ConflictedField } from "../spine/noteConflicts.js";
import { readUnit, shownHeadsOf } from "../spine/stampedMerge/index.js";
import { CodedStatusError } from "../statusError.js";
import { sha256Hex } from "../utils.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { recordVersion } from "../spine/noteVersions.js";
import type { ActorCtx } from "../types.js";
import { readableTitles } from "./agentSessionMemory.js";
import { anchorsForSaveOver, shownBodyKinds, shownOverStored, shownTextOf } from "./shownBody.js";
import { attributesFollowText } from "./bodyAttributeHeads.js";
import { applyNodeColumns } from "./nodeUpdate.js";
import { applyBodyChange } from "./bodySideEffects.js";
import { bodyAttributes } from "./nodes.js";
import { splitUnits } from "./eventLog/index.js";
import { watchHeldVersions } from "./bodyLineage.js";
import { putBlob } from "./blobs.js";

/** The notes (among `noteIds`, or all) whose body heads merged cleanly: not a conflict (shownBody.ts), read here because spine may not read the projection. */
async function mergedBodies(workspaceId: string, noteIds?: readonly string[]): Promise<Set<string>> {
  return new Set([...(await shownBodyKinds(workspaceId, noteIds))].filter(([, kind]) => kind === "merged").map(([id]) => id));
}

/** The readable live notes that hold two versions nobody has chosen between, by title (then id, so the order is stable). */
export async function listNoteConflicts(actor: ActorCtx, workspaceId: string): Promise<NoteConflict[]> {
  const merged = await mergedBodies(workspaceId);
  const conflicts = await conflictedNotes(workspaceId, undefined, { mergedBodies: merged });
  // the read policy and the titles in one query (agentSessionMemory.ts readableTitles: readable live notes only)
  const titles = await readableTitles(actor, workspaceId, [...conflicts.keys()]);
  const notes = await Promise.all([...titles].map(async ([id, title]) => {
    const { parts = [], fields = [] } = conflicts.get(id) ?? {};
    const given = merged.has(id) && fields.some((f) => f.fromText) ? bodyAttributes((await shownTextOf(workspaceId, id)) ?? "") : null;
    return { note_id: id, title: title ?? "", parts, shown: await headsMark(workspaceId, id), ...(fields.length ? { fields: fields.map((f) => fieldAsShown(f, given)) } : {}) };
  }));
  return notes.sort((a, b) => a.title.localeCompare(b.title) || (a.note_id < b.note_id ? -1 : 1));
}

/** A field as the list names it. One the text gives, over a merged body (`given`: what the shown text gives), is shown with the text's value: what keeping writes. */
function fieldAsShown({ name, shown, others, fromText }: ConflictedField, given: ReturnType<typeof bodyAttributes> | null): NonNullable<NoteConflict["fields"]>[number] {
  if (!fromText || !given) return { name, shown, others };
  const value = given.get(name)?.value ?? "";
  return { name, shown: value, others: [...new Set([shown, ...others])].filter((v) => v !== value) };
}

/** Which versions of the note's text are held here now, by their texts: a save may write a version again under another number (migration 325). */
async function headsMark(workspaceId: string, noteId: string): Promise<string> {
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  return sha256Hex((unit ? shownHeadsOf(unit) : []).map((h) => sha256Hex(h.value as string)).sort().join(" "));
}

/** What a person looking again may not be able to see: of each version held, the paragraphs the text shown now does not have. A version that has none is
 *  left out. */
async function otherParagraphs(workspaceId: string, noteId: string): Promise<Array<{ paragraphs: string[] }>> {
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  const texts = [...new Set((unit ? shownHeadsOf(unit) : []).map((h) => h.value as string))];
  const shown = await shownTextOf(workspaceId, noteId) ?? "";
  const here = new Set(splitUnits(shown).units.map((u) => u.key));
  return texts.map((text) => ({ paragraphs: splitUnits(text).units.filter((u) => !here.has(u.key)).map((u) => u.text) })).filter((v) => v.paragraphs.length > 0);
}

/** 409 `conflict_changed`: other versions are held than the person was shown. `versions` says what each has that the shown text does not. */
export class ConflictChanged extends CodedStatusError {
  constructor(readonly versions: Array<{ paragraphs: string[] }>) {
    super(409, "conflict_changed", "another version of this note arrived; look again before choosing");
  }
}

/** Nothing was left to choose when the lock was held: the transaction is rolled back, so no event records a choice that did nothing. Never leaves this file. */
class NothingToChoose extends StatusError {
  constructor() { super(409, "nothing left to choose"); }
}

/** The person keeps the version of `noteId` this device shows: every conflicted unit of the note is written again with it, as their write. Whether there is a
 *  conflict, and in which parts, is read under the workspace's write lock (withEventTransaction, held through the write), so the event says what was written;
 *  with nothing to choose there is no event (two requests at once, or an exchange that ended the conflict in between). */
export async function keepShownVersion(actor: ActorCtx, workspaceId: string, noteId: string, shown?: string): Promise<{ kept: number }> {
  requirePerson(actor, "choose between two versions of a note");
  try {
    return await withEventTransaction(workspaceId, async () => {
      const merged = await mergedBodies(workspaceId, [noteId]);
      // read before the write's authority check, told to nobody unless it passes: the event records the parts the write then keeps
      const parts = (await conflictedNotes(workspaceId, [noteId], { mergedBodies: merged })).get(noteId)?.parts ?? [];
      // the text the write below stores as the body, if it stores one: the event names it, as every event that saves a text does, for a replay of the
      // attribute derivation after a crash (services/dispatcherQueue.ts). An event that names a text also sets the merge base the write carries to other nodes
      // (db.ts insertEvent): the text it replaces, said here because a node joined by snapshot has no earlier event to take it from
      const view = await shownOverStored(workspaceId, noteId);
      return await mutate({
        actor, workspaceId,
        authority: { kind: "node", nodeId: noteId, op: "write_node" },
        event: {
          type: "NODE_VERSION_CHOSEN", targetType: "node", targetId: noteId,
          payload: { parts, ...(view ? { body_hash: sha256Hex(view.shown) } : {}) }, txMeta: { ui_context: "sync.conflict.keep_shown" },
          ...(view ? { baseHash: sha256Hex(view.stored) } : {}),
        },
        apply: async ({ eventId }) => {
          if (parts.length === 0) throw new NothingToChoose();
          // another version arrived since the person looked: they have not chosen over it
          const listed = shown !== undefined;
          if (listed && shown !== await headsMark(workspaceId, noteId)) throw new ConflictChanged(await otherParagraphs(workspaceId, noteId));
          // first, before anything is written: the attributes the text decides, written as the text being kept gives them
          const followed = await attributesFollowText({ workspaceId, noteId, actor, causeEventId: eventId, choosing: true });
          const body = await shownBodyToKeep(workspaceId, noteId, listed);
          const done = await keepShownVersions(workspaceId, noteId, {
            mergedBodies: merged,
            ...(body ? { keepBody: () => writeShownBody(actor, workspaceId, noteId, body, eventId) } : {}),
          });
          await retryWorkWaitingForAChoice(workspaceId);
          return { kept: done.kept + followed };
        },
      });
    });
  } catch (error) {
    if (error instanceof NothingToChoose) return { kept: 0 };
    throw error;
  }
}

/** The text the note shows when that is not its stored body (the winning head): what keeping the shown version writes as the body. null when it shows the
 *  stored body (one head, or a 'needs-decision' view, which shows the newer head): the body unit is then written again with the winning head (spine). The
 *  shown text is stored first (its version names it), and where its anchors stand is worked out while the heads still stand (anchorsForSaveOver: refuses
 *  rather than lose an anchor). */
async function shownBodyToKeep(workspaceId: string, noteId: string, listed: boolean): Promise<{ markdown: string; stored: string; hash: string; anchors: Awaited<ReturnType<typeof anchorsForSaveOver>>; holds: () => Promise<string[] | undefined> } | null> {
  const view = await shownOverStored(workspaceId, noteId);
  if (!view) return null;
  const anchors = await anchorsForSaveOver(workspaceId, noteId, view.shown);
  // chosen over the versions the person was shown, what it leaves out included; a request that does not say which it was shown records none of them
  const holds = listed
    ? await watchHeldVersions(workspaceId, noteId, { base: view.shown, replaced: view.shown, stored: view.shown, overView: true, conflicted: false })
    : async () => [];
  return { markdown: view.shown, stored: view.stored, hash: await putBlob(view.shown), anchors, holds };
}

/** The person's save of the shown text, as an edit's save writes a body (applyNodeColumns, its version, applyBodyChange): the body's other heads end, and the
 *  anchors are written where they stand on that text, so the anchors unit's heads end with it. */
async function writeShownBody(actor: ActorCtx, workspaceId: string, noteId: string, body: NonNullable<Awaited<ReturnType<typeof shownBodyToKeep>>>, eventId: string): Promise<void> {
  // `before` is read only when the save moves the note (parent_id): this writes the text alone
  const updated = await applyNodeColumns(workspaceId, noteId, { markdown: body.markdown }, { before: { isTag: false, parentId: null }, touchUpdatedAt: true, actor });
  await recordVersion({ workspaceId, noteId, unit: "body", contentHash: body.hash, kind: "updated", title: updated.title as string });
  await applyBodyChange({
    workspaceId, nodeId: noteId, title: updated.title as string,
    ...("placed" in body.anchors ? { previousMarkdown: body.markdown, anchorsOnPrevious: body.anchors.placed } : { previousMarkdown: body.stored }),
    markdown: body.markdown, eventId, actor, renamed: false, holdsVersions: await body.holds(),
    cascadeLabel: "sync.conflict.keep_shown.cascade", backupPrefix: "NODE_VERSION_CHOSEN",
  });
}
