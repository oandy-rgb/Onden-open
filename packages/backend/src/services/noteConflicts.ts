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
//   readNoteConflict(actor, ws, noteId)   → NoteConflictView               what the note shows, the versions beside it, the attributes in conflict and what each
//                                                                         choice leaves out, to whoever may read it (404 else)
//   resolveNoteConflict(actor, ws, noteId, { token, choice }) → NoteConflictResolved   a person who may write it keeps, takes another, or joins both
// Example: await keepShownVersion(actor, ws, id); // the next AI write on that note is no longer refused with sync_unit_in_conflict
import { requirePerson } from "../spine/authority.js";
import { retryWorkWaitingForAChoice } from "./outbox.js";
import { StatusError } from "../statusError.js";
import { mutate } from "../spine/mutate.js";
import type { NoteConflict, NoteConflictChoice, NoteConflictPart, NoteConflictResolved, NoteConflictView, NoteOtherVersion } from "@onden/contract";
import { conflictedNotes, keepShownVersions, versionsWaiting, type ConflictedField } from "../spine/noteConflicts.js";
import { readUnit, shownHeadsOf } from "../spine/stampedMerge/index.js";
import { CodedStatusError } from "../statusError.js";
import { sha256Hex } from "../utils.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { bodiesWithoutVersion, recordVersion } from "../spine/noteVersions.js";
import type { ActorCtx } from "../types.js";
import { readableTitles } from "./agentSessionMemory.js";
import { anchorsForSaveOver, bodyBasesOf, shownOverStored, shownTextOf } from "./shownBody.js";
import { attributesFollowText } from "./bodyAttributeHeads.js";
import { applyNodeColumns, updateNode, writtenSave } from "./nodeUpdate.js";
import { AuthorityError, assertAuthority } from "../spine/authority.js";
import { canReadNode } from "./readPolicy.js";
import { leftOut, mergeWholeBlocks, withoutRepeats, wordsOfBoth } from "./paragraphUnion.js";
import { mergedBodies } from "./noteConflictMarks.js";
import { applyBodyChange } from "./bodySideEffects.js";
import { bodyAttributes } from "./nodes.js";
import { splitUnits } from "./eventLog/index.js";
import { watchHeldVersions } from "./bodyLineage.js";
import type { Holds } from "../spine/bodyParents.js";
import { putBlob } from "./blobs.js";
import { recordBodyEdits } from "./bodyEdits.js";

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

/** The texts of the versions of the note's text held here now, the winning head's first. */
async function headTexts(workspaceId: string, noteId: string): Promise<string[]> {
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  return (unit ? shownHeadsOf(unit) : []).map((h) => h.value as string);
}

/** Which versions of the note's text are held here now, by their texts: a save may write a version again under another number (migration 325). */
async function headsMark(workspaceId: string, noteId: string): Promise<string> {
  return sha256Hex((await headTexts(workspaceId, noteId)).map((text) => sha256Hex(text)).sort().join(" "));
}

/** What a person looking again may not be able to see: of each version held, the paragraphs the text shown now does not have. A version that has none is
 *  left out. */
async function otherParagraphs(workspaceId: string, noteId: string): Promise<Array<{ paragraphs: string[] }>> {
  const texts = [...new Set(await headTexts(workspaceId, noteId))];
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
  const { kept } = await keepShown(actor, workspaceId, noteId, shown);
  return { kept };
}

/** keepShownVersion, with `before` run inside its write, and the version of the text it made (null: the text was not in conflict): what a save that follows
 *  in the same transaction is made from. Its change record says which versions the person chose over. */
async function keepShown(actor: ActorCtx, workspaceId: string, noteId: string, shown?: string,
  { before }: { before?: () => Promise<void> } = {}): Promise<{ kept: number; version: string | null }> {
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
          await before?.();
          // another version arrived since the person looked: they have not chosen over it
          const listed = shown !== undefined;
          if (listed && shown !== await headsMark(workspaceId, noteId)) throw new ConflictChanged(await otherParagraphs(workspaceId, noteId));
          // first, before anything is written: the attributes the text decides, written as the text being kept gives them
          const followed = await attributesFollowText({ workspaceId, noteId, actor, causeEventId: eventId, choosing: true });
          const holds = await versionsChosenOver(workspaceId, noteId, listed);
          const body = await shownBodyToKeep(workspaceId, noteId);
          let version: string | null = null;
          const done = await keepShownVersions(workspaceId, noteId, {
            mergedBodies: merged,
            ...(body ? { keepBody: async () => { version = await writeShownBody(actor, workspaceId, noteId, body, eventId, holds); } } : {}),
          });
          if (!body && parts.includes("text")) version = await recordKeptBody(actor, workspaceId, noteId, holds);
          await retryWorkWaitingForAChoice(workspaceId);
          return { kept: done.kept + followed, version };
        },
      });
    });
  } catch (error) {
    if (error instanceof NothingToChoose) return { kept: 0, version: null };
    throw error;
  }
}

/** The note's title and shown text, or 404 as any note the actor may not read. */
async function shownNote(actor: ActorCtx, workspaceId: string, noteId: string): Promise<{ title: string; text: string }> {
  const title = (await readableTitles(actor, workspaceId, [noteId])).get(noteId);
  if (title === undefined || !(await canReadNode(actor, noteId))) throw new StatusError(404, "node not found");
  return { title: title ?? "", text: (await shownTextOf(workspaceId, noteId)) ?? "" };
}

/** A person who may write the note. */
async function mayResolve(actor: ActorCtx, noteId: string): Promise<boolean> {
  try {
    requirePerson(actor, "choose between two versions of a note");
    await assertAuthority(actor, { kind: "node", nodeId: noteId, op: "write_node" });
    return true;
  } catch (error) {
    if (error instanceof AuthorityError) return false;
    throw error;
  }
}

/** A version as the view offers it, with what it was made of (`body` absent: the same text as the stored one). */
type OtherVersion = { offered: Omit<NoteOtherVersion, "drops">; body?: string; base: string | null };

/** The versions beside what the note shows, each as the note would read with it: its own text where the two differ from what both were written from
 *  (bodyBasesOf, each version its own), and what the note shows elsewhere (the whole of its text when that cannot be said). One that would change nothing
 *  is left out. `held`: the shown text and every head's, what no paragraph may stand more often than. */
async function otherVersions(workspaceId: string, noteId: string, current: { title: string; text: string }, held: readonly string[]): Promise<OtherVersion[]> {
  const waiting = await versionsWaiting(workspaceId, noteId, { mergedBodies: await mergedBodies(workspaceId, [noteId]) });
  const bases = await bodyBasesOf(workspaceId, noteId);
  const out = new Map<string, OtherVersion>();
  for (const v of waiting) {
    const base = v.body === undefined ? null : bases.get(v.body) ?? null;
    const with_ = v.body === undefined ? null : base === null ? v.body : withoutRepeats(mergeWholeBlocks(base, v.body, current.text), held);
    const text = with_ === current.text ? null : with_;
    const title = v.title === undefined || v.title === current.title ? null : v.title;
    if (text === null && title === null) continue;
    const id = sha256Hex(JSON.stringify([v.title ?? null, v.body ?? null]));
    out.set(id, { offered: { id, title, text }, body: v.body, base });
  }
  return [...out.values()];
}

/** What the note shows, the versions beside it, and what each choice writes and leaves out. The one working-out, for the view and for the write. */
async function choicesOf(actor: ActorCtx, workspaceId: string, noteId: string) {
  const current = await shownNote(actor, workspaceId, noteId);
  const merged = await mergedBodies(workspaceId, [noteId]);
  const { parts = [], fields = [] } = (await conflictedNotes(workspaceId, [noteId], { mergedBodies: merged })).get(noteId) ?? {};
  const given = merged.has(noteId) && fields.some((f) => f.fromText) ? bodyAttributes(current.text) : null;
  const held = [current.text, ...await headTexts(workspaceId, noteId)];
  const others = parts.length === 0 ? [] : await otherVersions(workspaceId, noteId, current, held);
  const sides = others.flatMap(({ offered, body, base }) => (offered.text === null ? [] : [{ text: offered.text, body, base }]));
  const both = withoutRepeats(wordsOfBoth(current.text, sides), held);
  const screens = [current.text, ...sides.map((s) => s.text)];
  const versions = others.map(({ offered }) => ({ ...offered, drops: offered.text === null ? [] : leftOut(offered.text, screens) }));
  return {
    current, both, parts, versions, fields: fields.map((f) => fieldAsShown(f, given)),
    keep_drops: parts.length === 0 ? [] : leftOut(current.text, screens),
    both_drops: parts.length === 0 ? [] : leftOut(both, screens),
  };
}

/** The view of `choices`, with the mark that stands for everything it says. */
async function viewOf(actor: ActorCtx, noteId: string, { both: _text, fields, ...said }: Awaited<ReturnType<typeof choicesOf>>): Promise<NoteConflictView> {
  return {
    note_id: noteId, ...said, ...(fields.length ? { fields } : {}), can_resolve: said.parts.length > 0 && (await mayResolve(actor, noteId)),
    token: sha256Hex(JSON.stringify([said, fields])),
  };
}

/** What the note shows and the versions beside it. */
export async function readNoteConflict(actor: ActorCtx, workspaceId: string, noteId: string): Promise<NoteConflictView> {
  return viewOf(actor, noteId, await choicesOf(actor, workspaceId, noteId));
}

/** Put in the note's history every text the choice is about that no version of the note holds yet, so what was not chosen can be got back. */
async function keepInHistory(workspaceId: string, noteId: string, title: string, texts: readonly string[]): Promise<void> {
  const byHash = new Map(texts.map((t) => [sha256Hex(t), t] as const));
  for (const hash of await bodiesWithoutVersion(workspaceId, noteId, [...byHash.keys()])) {
    const text = byHash.get(hash)!;
    await putBlob(text);
    await recordVersion({ workspaceId, noteId, unit: "body", contentHash: hash, kind: "set_aside", title });
  }
}

/** The person's choice between the versions, all of it in one transaction: every version ends (keepShownVersion), and for `use` or `both` the text and
 *  title are then an ordinary save of theirs over what the note showed, which undo takes back like any save. `token` is that of the view they chose from:
 *  when the note or its versions are no longer what it showed, 409 `conflict_changed` and nothing is written. */
export async function resolveNoteConflict(actor: ActorCtx, workspaceId: string, noteId: string,
  { token, choice }: { token: string; choice: NoteConflictChoice }): Promise<NoteConflictResolved> {
  requirePerson(actor, "choose between two versions of a note");
  return withEventTransaction(workspaceId, async () => {
    const choices = await choicesOf(actor, workspaceId, noteId);
    const view = await viewOf(actor, noteId, choices);
    // before anything about the versions is said: whoever may not write the note gets the write check's own refusal
    await assertAuthority(actor, { kind: "node", nodeId: noteId, op: "write_node" });
    if (view.parts.length === 0) return { resolved: false, undo_event_id: null };
    if (view.token !== token) throw new CodedStatusError(409, "conflict_changed", "this note or its versions changed; look again before choosing");
    const { current, versions } = view;
    let next = current;
    if (typeof choice === "object") {
      const used = versions.find((v) => v.id === choice.use);
      if (!used) throw new CodedStatusError(409, "conflict_changed", "that version is not held any more");
      next = { title: used.title ?? current.title, text: used.text ?? current.text };
    } else if (choice === "both") {
      next = { title: current.title, text: choices.both };
    }
    const waiting = await versionsWaiting(workspaceId, noteId, { mergedBodies: await mergedBodies(workspaceId, [noteId]) });
    // the view they chose from showed every version, so what is written now is chosen over all of them
    const { version } = await keepShown(actor, workspaceId, noteId, await headsMark(workspaceId, noteId), {
      before: () => keepInHistory(workspaceId, noteId, current.title, [current.text, ...waiting.flatMap((v) => (v.body === undefined ? [] : [v.body]))]),
    });
    const changes = {
      ...(next.text !== current.text ? { markdown: next.text } : {}),
      ...(next.title !== current.title ? { title: next.title } : {}),
    };
    if (Object.keys(changes).length === 0) return { resolved: true, undo_event_id: null };
    const saved = writtenSave(await updateNode(workspaceId, noteId, changes, {
      actor, ...(changes.markdown !== undefined ? { baseMarkdown: current.text, ...(version ? { basedOnVersion: version } : {}) } : {}),
    }));
    // keeping wrote the attributes of the shown text; they follow the text saved last (an ordinary save takes no attribute away)
    if (changes.markdown !== undefined) await attributesFollowText({ workspaceId, noteId, actor, causeEventId: saved.eventId, choosing: true });
    return { resolved: true, undo_event_id: saved.eventId };
  });
}

/** The text the note shows when that is not its stored body (the winning head): what keeping the shown version writes as the body. null when it shows the
 *  stored body (one head, or a 'needs-decision' view, which shows the newer head): the body unit is then written again with the winning head (spine). The
 *  shown text is stored first (its version names it), and where its anchors stand is worked out while the heads still stand (anchorsForSaveOver: refuses
 *  rather than lose an anchor). */
async function shownBodyToKeep(workspaceId: string, noteId: string): Promise<{ markdown: string; stored: string; hash: string; anchors: Awaited<ReturnType<typeof anchorsForSaveOver>> } | null> {
  const view = await shownOverStored(workspaceId, noteId);
  if (!view) return null;
  const anchors = await anchorsForSaveOver(workspaceId, noteId, view.shown);
  return { markdown: view.shown, stored: view.stored, hash: await putBlob(view.shown), anchors };
}

type ChosenOver = () => Promise<Holds | undefined>;

/** The versions a choice ends, for its change record: those the person was shown, what the kept text leaves out included; a request that does not say which
 *  it was shown (`listed`) names none, so nothing is concluded from it. Call before the write, and what it returns after (watchHeldVersions). Without it the
 *  record says only which text was kept, and words of it that a version chosen over had removed read later as nobody's: they leave the note unasked. */
async function versionsChosenOver(workspaceId: string, noteId: string, listed: boolean): Promise<ChosenOver> {
  if (!listed) return async () => ({ versions: [], incomplete: false });
  const shown = (await shownTextOf(workspaceId, noteId)) ?? "";
  return watchHeldVersions(workspaceId, noteId, { base: shown, replaced: shown, stored: shown, overView: true, conflicted: false });
}

/** The version of a kept text that is the stored body already: nothing of the note changes, but the choice is one to be known by (versionsChosenOver). */
async function recordKeptBody(actor: ActorCtx, workspaceId: string, noteId: string, holds: ChosenOver): Promise<string | null> {
  const { title, text } = await shownNote(actor, workspaceId, noteId); // every version has ended, so it shows its stored body
  const version = await recordVersion({ workspaceId, noteId, unit: "body", contentHash: await putBlob(text), kind: "updated", title });
  await recordBodyEdits({ workspaceId, noteId, stored: text, previous: text, base: text, system: false, holds: await holds() }); // a person's (requirePerson)
  return version;
}

/** The person's save of the shown text, as an edit's save writes a body (applyNodeColumns, its version, applyBodyChange): the body's other heads end, and the
 *  anchors are written where they stand on that text, so the anchors unit's heads end with it. */
async function writeShownBody(actor: ActorCtx, workspaceId: string, noteId: string, body: NonNullable<Awaited<ReturnType<typeof shownBodyToKeep>>>, eventId: string, holds: ChosenOver): Promise<string | null> {
  // `before` is read only when the save moves the note (parent_id): this writes the text alone
  const updated = await applyNodeColumns(workspaceId, noteId, { markdown: body.markdown }, { before: { isTag: false, parentId: null }, touchUpdatedAt: true, actor });
  const version = await recordVersion({ workspaceId, noteId, unit: "body", contentHash: body.hash, kind: "updated", title: updated.title as string });
  await applyBodyChange({
    workspaceId, nodeId: noteId, title: updated.title as string,
    ...("placed" in body.anchors ? { previousMarkdown: body.markdown, anchorsOnPrevious: body.anchors.placed } : { previousMarkdown: body.stored }),
    markdown: body.markdown, eventId, actor, renamed: false, holds: await holds(),
    // the text the note showed: a note over the body cap once merged keeps it whichever body the anchors move from (noteSize.ts)
    shownBefore: body.markdown,
    cascadeLabel: "sync.conflict.keep_shown.cascade", backupPrefix: "NODE_VERSION_CHOSEN",
  });
  return version;
}
