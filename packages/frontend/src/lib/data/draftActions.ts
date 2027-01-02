// The overview editor's draft machinery (H4 keystroke isolation).
//
// Draft text / title / save status live in lib/appStore so a keystroke
// re-renders ONLY draft subscribers (OverviewEditorHost), never the whole
// BuilderApp tree. The autosave/flush logic that used to be effects inside
// useOverviewMode lives here as module functions — scheduling happens inside
// the setters (when dirty), which is exactly what the old
// `useEffect(..., [overviewDraft, overviewTitleDraft])` did one render later.
//
// ONE save path for every trigger (debounce fire, node switch, manual ⌘S,
// pagehide). The pendingSave snapshot keeps the node the edit BELONGS to, so
// a flush saves the right node even after selection moved on.

import { useCallback, useSyncExternalStore } from "react";
import { restoreEditorChanges, takeEditorChanges } from "../editorChangeLog";
import { type ContentNode, nodeNeedsBody } from "../api";
import { createSaveDebounce, SAVE_DEBOUNCE_MS } from "../persistScheduler";
import { noteWriter } from "./domainWriters";
import { bodyVersionOf } from "./bodyVersions";
import { t } from "../i18n";
import { flushLocalDbSync } from "../localDb";
import { runsWithoutLocalCopy } from "../localCopyState";
import { setBeforeChunkReload } from "../lazyWithReload";
import { WriteActionError, WriteStorageError, classifyWriteFailure } from "./writeErrors";
import { type WriteRequest } from "./writeQueue";
import { draftJournal } from "./draftJournal";
import { createNoteSaves } from "./noteSaves";
import { RECORDS_TYPING } from "./typingDue";
import { makeDraftTyping, type TypingStatus } from "./draftTyping";
import { withNoteText } from "./storeOps";
import { noteSizeProblem } from "@onden/markdown";
import { todayId } from "../localDate";
import { getRecoveryWrites, recoveryHolding, wasCarried, subscribeRecovery, getQueuedToRecoveryRevision, onNoteSaveTaken } from "./writeRecovery";
import { getPendingCount, hasUnconfirmedWrite, onPendingWritesChange } from "./syncStatus";
import { targetsEntity } from "../pendingWriteTargets";
import { subscribeSpaces } from "../spacesState";
import { noteEditRule } from "../noteEditRule";
import {
  getAppState, setAppState, setData, subscribeApp, addToast,
  type SaveStatus, type RoomSaveStatus, getNode } from "../appStore";

import { registerModuleState } from "../moduleState";
import { onSignOutElsewhere } from "../sessionStore";
// The shared note writer is domainWriters' `noteWriter` (the one data context). It is read where a save is sent, not
// copied at load: domainWriters → nodeMutations → drafts → this module is an import cycle, and a copy taken while
// domainWriters is still loading would be undefined.
let draftRevision = 0;

// The latest unsaved edit, snapshotted with the node it belongs to. A flush
// can then save the RIGHT node even after selection moved on (node switch)
// or the page is going away (pagehide) — the two windows where the debounce
// timer alone silently dropped the typing since the last save (at most SAVE_MAX_WAIT_MS of it).
/** `titleOnly`: the body is kept elsewhere (a live-editing room, or the typing record), so this save carries the title alone. */
type PendingSave = { titleOnly?: boolean; node: ContentNode; title: string; draft: string };
type Draft = {
  snapshot?: Readonly<{ markdown: string; title: string; status: SaveStatus }>;
  id: string; views: number; revision: number;
  /** The note's row as this draft last saw it, for text typed after a sync took the note out of the store. */
  node: ContentNode;
  overviewDraft: string; overviewTitleDraft: string; saveStatus: SaveStatus;
  pending: PendingSave | null; rejected: PendingSave | null;
  composing: Set<symbol>; composed: (() => void)[]; autosave: ReturnType<typeof createSaveDebounce>;
};
const open = new Map<string, Draft>();
const subscribers = new Map<string, Set<() => void>>();
export function useDraftSnapshot(id: string | undefined) {
  const subscribe = useCallback((notify: () => void) => {
    if (!id) return () => {};
    const listeners = subscribers.get(id) ?? new Set<() => void>();
    subscribers.set(id, listeners);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) subscribers.delete(id);
    };
  }, [id]);
  const read = () => id ? open.get(id)?.snapshot : undefined;
  return useSyncExternalStore(subscribe, read, read);
}
// Only this projection follows the legacy single-page selection.
let overview: Draft | undefined;
let releaseOverview: (() => void) | undefined;
function publish(d: Draft, status: SaveStatus): void {
  d.saveStatus = status;
  if (open.get(d.id) !== d) return;
  // (`d.saveStatus` is the draft's own saves; where the body is recorded typing, what is shown is the worse of the two)
  const shown = bodyKeeper(d.id) === "record" ? worse(status, typing!.status(d.id)) : status;
  d.snapshot = { markdown: d.overviewDraft, title: d.overviewTitleDraft, status: shown };
  if (d === overview) setAppState({ overviewDraft: d.overviewDraft, overviewTitleDraft: d.overviewTitleDraft, saveStatus: shown });
  subscribers.get(d.id)?.forEach(notify => notify());
}
const STATUS_ORDER: SaveStatus[] = ["saved", "queued", "held", "saving", "unsaved", "rejected"];
const worse = (a: SaveStatus, b: TypingStatus): SaveStatus => (STATUS_ORDER.indexOf(b) > STATUS_ORDER.indexOf(a) ? b : a);

// A note in no live-editing room keeps its body in this device's typing record (draftTyping.ts), and the draft's saves carry the title
// only. Null on a page with no place for such a record: there the draft's saves carry both.
const typing = RECORDS_TYPING ? makeDraftTyping({
  show(nodeId, markdown) {
    const d = open.get(nodeId);
    if (!d || bodyKeeper(nodeId) === "room") return;
    d.overviewDraft = markdown;
    publish(d, d.saveStatus);
  },
  composing: (nodeId) => roomSeam.composing(nodeId),
  changed(nodeId) {
    const d = open.get(nodeId);
    if (d) publish(d, d.saveStatus);
  },
  stored(nodeId, markdown) {
    bases.set(nodeId, baseOf(nodeId, markdown, bases.get(nodeId)?.title ?? getNode(nodeId)?.title ?? ""));
    lastAcceptedBody.set(nodeId, markdown);
    failedTexts.delete(nodeId);
    // (the server's answer to the delivery: newer than a row skipped while the words were unsent)
    remoteSkipped.delete(nodeId);
    setData((current) => withNoteText(current, nodeId, markdown));
  },
  online: () => getAppState().online,
  lay(nodeId, markdown) {
    const node = getNode(nodeId);
    // (a kept body is in the draft's saves, which are newer than any record's words)
    if (!node || nodeNeedsBody(node) || node.markdown === markdown || bodyKeeper(nodeId) === "kept") return;
    setData((current) => withNoteText(current, nodeId, markdown));
  },
  differs(nodeId, markdown) {
    const node = getNode(nodeId);
    return !open.has(nodeId) && bodyKeeper(nodeId) !== "kept" && !!node && !nodeNeedsBody(node) && node.markdown !== markdown;
  },
  keep: keepInDraft,
  settled: (nodeId) => settleNoteSaves(nodeId),
}) : null;
if (typing) subscribeApp(() => { if (getAppState().data.nodes.length) typing.rowsChanged(); });

/** Who keeps the note's body on this page: a live-editing room, the typing record, or the draft's own saves ("kept": they do,
 *  and no record may take it). Every place that has to know asks here. */
function bodyKeeper(nodeId: string): "room" | "record" | "kept" | "draft" {
  return rooms?.has(nodeId) ? "room" : typing?.has(nodeId) ? "record" : kept.has(nodeId) ? "kept" : "draft";
}
/** Notes whose body no record may take until their queued writes are gone: rewritten while typed words were still to be sent
 *  (the queue has those words ahead of the rewrite, so what is typed next has to queue behind it), with a record that could
 *  not be opened, or left by a room with a text the server may never have had. */
const kept = new Set<string>();

/** The draft's own saves take over `text`, typed on `base`, which no record holds (draftTyping.ts). True also where the save was
 *  refused and recovery has the words: a leaving page has nothing more to keep of them, and would send the older text again. */
function keepInDraft(nodeId: string, base: string, text: string, leaving: boolean): Promise<boolean> {
  return saveTaken(nodeId, base, text, leaving).then((saved) => saved || !!recoveryHolding(nodeId, { markdown: text }));
}

function saveTaken(nodeId: string, base: string, text: string, leaving: boolean): Promise<boolean> {
  // A room has the note now, or the draft keeps the body already: what either shows is not replaced by this older text. The
  // older words are saved on their own, and are taken in as anyone else's save.
  if (kept.has(nodeId) || bodyKeeper(nodeId) === "room") return text === base ? Promise.resolve(true) : saveNoteBody(nodeId, text, base, { keepalive: leaving }).then(() => true, () => false);
  kept.add(nodeId);
  const shown = open.get(nodeId);
  const node = getNode(nodeId) ?? shown?.node;
  const d = shown ?? (text !== base && node && !nodeNeedsBody(node) ? startDraft(node) : undefined);
  if (!d) return text === base ? Promise.resolve(true) : saveNoteBody(nodeId, text, base, { keepalive: leaving }).then(() => true, () => false);
  // (the draft's own base may be the note's row, which reads words the server does not have)
  bases.set(nodeId, baseOf(nodeId, base, bases.get(nodeId)?.title ?? d.overviewTitleDraft));
  if (text === base) return Promise.resolve(true);
  typeIntoDraft(nodeId, { markdown: text });
  // (a draft made only for this closes once its save is handed over)
  return flushOne(d, { keepalive: leaving });
}

// Per note: the server text its draft was derived from (GAP-186). A save sends
// it as the three-way-merge base. It is NOT the store row's current markdown:
// a sync can put another writer's newer body there while the draft still
// lacks it, and using that as the base made the server read the other
// writer's lines as "deleted by me" and drop them.
// It is read when a save is SENT, after the note's previous save has settled
// (see flushPendingSave): text typed while a save is in flight derives from
// that save, so capturing the base at keystroke time made the server re-apply
// the first save's text and duplicate it. Kept per note because a note left
// mid-save still has a save to send after the editor moved on.
// `version`: which version of the note's text `markdown` is, when the server said (bodyVersions.ts); the save names it
// (`based_on_version`) so the server's edit log records the save on exactly that version.
type MergeBase = { markdown: string; title: string; version?: string };
const bases = new Map<string, MergeBase>();
// Per note: the newest body this tab had the server accept. A BODY_CONFLICT
// that left out text found here tells this tab its words lost (bodyConflict.ts).
const lastAcceptedBody = new Map<string, string>();
/** The newest body this tab had accepted for the note, if it saved it. */
export function ownAcceptedBody(nodeId: string): string | undefined {
  return lastAcceptedBody.get(nodeId);
}
// The unsent snapshot whose save was refused. Autosave, a node switch and
// pagehide do not send it again (each retry was a new idempotency key and a new
// error); the refused input stays in recovery. Typing makes a new snapshot,
// and an explicit save (⌘S, restore, sign-out) retries it.
// Per note: the titles and texts of the saves the server refused. Typing makes a new snapshot and clears
// `rejectedSave`, but if the user's text comes back to exactly one that was refused (typed and deleted again, or the
// refusal arrived after newer typing), sending it would repeat a request the server already decided. Every one since
// the server last took a save of the note counts, not only the newest; only the latest few are kept, as each is a whole
// text. A taken save keeps the newest at most, while recovery holds it (endRefusals).
// Dropped by an explicit retry (⌘S, restore, sign-out).
const refusedTexts = new Map<string, string[]>();
const REFUSED_KEPT = 20;
const refusedKey = (title: string, draft: string) => JSON.stringify([title, draft]);
// Per note: the text of the newest save of it that failed, until a later save
// of the note succeeds. prepareEditorForReload asks whether that text sits in
// recovery; it is not kept for any other purpose.
const failedTexts = new Map<string, { markdown: string; title?: string }>();
// Per note: the saves handed to the writer and not yet answered (noteSaves.ts). The editor hands over no other until
// they are (flushOne), so what is typed meanwhile waits in the draft, where the newest replaces it. While a save of the
// editor is among them, its answer settles the merge base, so nothing else may move it underneath (saveNoteBody).
// A note the editor left keeps its base only while it still has a save to send.
const saves = createNoteSaves((nodeId) => {
  if (!open.has(nodeId)) bases.delete(nodeId);
  letGoIfReadOnly(nodeId);
});
// Notes whose newer row applyRemoteNode had to skip (unsaved input or a save in flight) and has not applied
// since. The look after a save settles trusts this over the draft revision, which a reseed (body evicted and
// loaded again) bumps without any typing.
const remoteSkipped = new Set<string>();


/** Before an operation on one whole note that reads the server's copy first (restore a version of it, rewrite its
 *  body, duplicate it): that note's own edits go first. Its unsaved edit is sent now, ahead of the operation, and this waits until
 *  every save of the note is accepted, queued or refused; false when one was refused (or could not be stored). Another
 *  note's edit is left to its autosave. `retryRejected`: send an input the server already refused once more.
 *  A delete does not wait for answers: sendNoteEditsNow. */
export function settleNoteSaves(nodeId: string, opts: { retryRejected?: boolean } = {}): Promise<boolean> {
  const d = open.get(nodeId);
  let ordinary = d?.pending ? flushOne(d, opts) : saves.settled(nodeId) ?? Promise.resolve(true);
  if (bodyKeeper(nodeId) === "record") ordinary = Promise.all([ordinary, typing!.settle(nodeId)]).then(([ok, typed]) => ok && typed.ok);
  if (bodyKeeper(nodeId) !== "room") return ordinary;
  return Promise.all([ordinary, rooms!.settle(nodeId)]).then(([ok, unstored]) => {
    // A refused save was told by the writer; a shared note's room that has not stored the text tells nobody.
    if (ok && unstored.length) addToast(t("Your latest text has not reached the server yet. Try again in a moment."), "info");
    return ok && !unstored.length;
  });
}

/** Before a delete that takes the note: its edits enter the write order now, synchronously, so the delete written next
 *  is behind them in the offline queue and on the send lane (writeLifecycle). The unsent edit is
 *  handed over now, also while an earlier save is in flight (built on that one's text). No
 *  answer is awaited: waiting for one first would leave the delete outside the queue for a whole round trip, and a
 *  connection lost meanwhile kept it off the server. An input the server already refused is not sent again (its text
 *  is in recovery). Another note's edit is left to its autosave.
 *  Without this, a delete took the note out of the store at once, the edit found no note to go to and was never sent,
 *  and Undo brought back the text as last saved (test/deleteSendsUnsavedEdit.test.tsx). */
export function sendNoteEditsNow(nodeId: string): void {
  const d = open.get(nodeId);
  if (d?.pending) void flushOne(d, { now: true });
  if (bodyKeeper(nodeId) === "record") typing!.sendNow(nodeId);
}

function snapshot(d: Draft, node: ContentNode): void {
  const keeper = bodyKeeper(d.id);
  d.pending = { titleOnly: keeper === "room" || keeper === "record", node, title: d.overviewTitleDraft, draft: d.overviewDraft };
  d.revision = ++draftRevision;
}

/** The user typed in `nodeId`'s editor: update its draft and autosave. Input
 *  tagged with a note the editor no longer shows (a change event that lands
 *  after a switch) never reaches the note now open. */
export function typeIntoDraft(nodeId: string, change: { markdown?: string; title?: string }): void {
  const d = open.get(nodeId);
  if (!d) return;
  // Deleted on another device while its editor still shows it: the typed text is kept, and its save, which the writer
  // cannot make any more, puts it in recovery.
  const node = d.node = getNode(nodeId) ?? d.node;
  // A live-editing room keeps the body: the text is the room's, shown and never sent as a save of its own (draftRoomHold.ts).
  if (change.markdown !== undefined && rooms?.type(nodeId, change.markdown)) {
    if (change.title === undefined) return;
    change = { title: change.title };
  } else if (change.markdown !== undefined && bodyKeeper(nodeId) === "record") {
    d.overviewDraft = change.markdown;
    d.revision = ++draftRevision;
    typing!.type(nodeId, change.markdown);
    if (change.title === undefined) { publish(d, d.saveStatus); return; }
    change = { title: change.title };
  }
  if (change.markdown !== undefined && bodyKeeper(nodeId) === "kept") typing?.draftTyped(nodeId, change.markdown);
  d.overviewDraft = change.markdown ?? d.overviewDraft;
  d.overviewTitleDraft = change.title ?? d.overviewTitleDraft;
  snapshot(d, node);
  if (bodyKeeper(nodeId) !== "room") keepTyped(d, draftJournal.typed, typedBack(d));
  d.autosave.run(() => { void flushOne(d); });
  publish(d, "unsaved");
}

/** A merge base: the text, the title and the version the server said that text is (when it did). */
function baseOf(nodeId: string, markdown: string, title: string): MergeBase {
  const version = bodyVersionOf(nodeId, markdown);
  return version === undefined ? { markdown, title } : { markdown, title, version };
}

/** Snapshot the editor's text without saving it. Null means this editor does
 * not own that note (including while a slim body is still loading). An empty
 * string is an intentional draft, not a reason to use the saved body. */
export function readOverviewDraft(nodeId: string): { title: string; markdown: string } | null {
  const state = open.get(nodeId);
  if (!state) return null;
  return { title: state.overviewTitleDraft, markdown: state.overviewDraft };
}

/** The newest body this page has for `nodeId`, saved or not: a live-editing room's, also for the moment it takes to leave
 *  it (the editor is gone by then), else the open editor's. Null when the page has none but the store's row. */
export function bodyOnThisPage(nodeId: string): string | null {
  return rooms?.get(nodeId)?.text ?? open.get(nodeId)?.overviewDraft ?? null;
}

/** Node switch (or first mount): flush the PREVIOUS node's pending edit (it
 *  used to be dropped on the floor with the timer), then load the new node's
 *  content into the drafts. */
export function resetDraftForNode(node: ContentNode | null): void {
  // A second view joins the existing draft. Only switching notes may flush
  // the timer or replace the merge base; row updates go through applyRemoteNode.
  if (node && overview?.id === node.id) return;
  overview = undefined;
  releaseOverview?.();
  releaseOverview = node ? joinDraft(node) : undefined;
  overview = node ? open.get(node.id) : undefined;
  if (overview) publish(overview, overview.saveStatus);
  else setAppState({ overviewDraft: "", overviewTitleDraft: "", saveStatus: "saved" });
}

export function joinDraft(node: ContentNode): () => void {
  if (nodeNeedsBody(node)) return () => {};
  // (the queue is empty and no save is on its way: a record may take the body again)
  if (!open.has(node.id) && getPendingCount() === 0 && !saves.busy(node.id)) kept.delete(node.id);
  const d = open.get(node.id) ?? startDraft(node);
  d.views++;
  let released = false;
  return () => {
    if (released || open.get(d.id) !== d) return;
    released = true;
    if (--d.views) return;
    // no editor shows it, so no composition is open in one
    d.composing.clear();
    compositionOver(d);
    draftRevision++;
    void flushOne(d);
    closeIfSent(d);
    if (!saves.busy(d.id)) bases.delete(d.id);
  };
}

/** A draft no view shows stays open only while it holds text waiting for the note's save in flight: a view opened
 *  meanwhile joins it (and so shows that text), and a page exit or a delete still finds it. */
function closeIfSent(d: Draft): void {
  if (d.views || (d.pending && d.pending !== d.rejected) || open.get(d.id) !== d) return;
  open.delete(d.id);
  compositionOver(d);
  typing?.leave(d.id);
  subscribers.get(d.id)?.forEach(notify => notify());
}

function startDraft(node: ContentNode): Draft {
  // Text typed in this note whose save has not settled is newer than the row.
  const newest = saves.typed(node.id);
  const inFlight = saves.busy(node.id);
  // A title equal to the one this draft started from was never typed: the save
  // did not send it, and the row may hold another device's newer rename.
  const typedTitle = newest && newest.title !== (bases.get(node.id)?.title ?? node.title) ? newest.title : undefined;
  const markdown = refusedBody(node.id, node.markdown ?? "", node.title ?? "");
  if (!(inFlight && bases.has(node.id))) {
    bases.set(node.id, baseOf(node.id, markdown, node.title ?? ""));
  }
  // (a note with a room is the room's: draftRoomHold.ts)
  const keeper = bodyKeeper(node.id);
  if (typing && (keeper === "draft" || keeper === "record")) typing.join(node.id, node.markdown ?? "", node.updated_at?.split("T")[0]);
  // An older save finishing must not touch this draft (it checks the revision).
  const d: Draft = {
    id: node.id, node, views: 0, revision: ++draftRevision, pending: null, rejected: null,
    composing: new Set(), composed: [], autosave: createSaveDebounce(SAVE_DEBOUNCE_MS.overview),
    saveStatus: inFlight ? "saving" : draftStatusFor(node?.id),
    overviewDraft: (node && rooms?.get(node.id)?.text) ?? typing?.text(node.id) ?? newest?.markdown ?? markdown,
    overviewTitleDraft: typedTitle ?? node?.title ?? "",
  };
  open.set(node.id, d);
  publish(d, d.saveStatus);
  return d;
}

/** The note's body is in use: an editor shows it or holds an unsent edit, a save has not settled, or the server has
 *  not confirmed a write on it (queued offline too). The sync engine keeps such a note's body in memory. */
export function isBodyInUse(nodeId: string): boolean {
  return open.has(nodeId) || saves.busy(nodeId) || hasUnconfirmedWrite(nodeId) || !!typing?.unsent(nodeId);
}

// A queue acknowledgement belongs to the note, even if its editor has closed.
// It lasts until the queue holding it drains: then its outcome is decided once
// (an accepted replay ends it; a refused one stays "rejected" until the note is
// saved directly), so a later queued write or refusal is not read as its own.
// `before` is what the server held when the first write still waiting was made: a retry of a refused one starts there.
// `sent` is the text of the newest such write: a refused receipt lasts only while the editor still builds on it.
type QueueReceipt = { recovered: number; earlier: Set<string>; before: MergeBase; sent: { markdown: string; title: string }; refused?: true; cards?: string[] };
let queuedDrafts = new Map<string, QueueReceipt>();

/** Whether the refused text's title was typed: an untyped one is only the title the note had, and another device may
 *  rename the note without taking anything from the words. */
const titleWasTyped = (receipt: QueueReceipt) => receipt.sent.title.trim() !== "" && receipt.sent.title !== receipt.before.title;

/** The text to show for a note whose row holds `markdown`: a rename on another device brings the row without the
 *  refused words (the server never had them), and they stay in the editor, where the retry is. */
function refusedBody(nodeId: string, markdown: string, title: string): string {
  const receipt = queuedDrafts.get(nodeId);
  return receipt?.refused && !titleWasTyped(receipt) && markdown === receipt.before.markdown && title !== receipt.before.title
    ? receipt.sent.markdown : markdown;
}

/** The note's queue receipt. A refused one ends once an accepted save carried its words (cardFate.ts), or once other text (the server's, another device's) replaced the refused
 *  text the editor builds on: a retry would send that text from an older base, and the merge would double it or bring
 *  back what was deleted. The words of this device stay in recovery. */
function receiptFor(nodeId: string): QueueReceipt | undefined {
  const receipt = queuedDrafts.get(nodeId);
  const base = bases.get(nodeId), node = getNode(nodeId);
  if (!receipt?.refused) return receipt;
  const { markdown, title } = receipt.sent;
  // An accepted save carried the words, this retry or any other: nothing is left to retry.
  const carried = !!receipt.cards?.length && receipt.cards.every(wasCarried);
  if (!carried && (!base || (node && nodeNeedsBody(node)) || (base.markdown === markdown && (!titleWasTyped(receipt) || base.title === title)))) return receipt;
  queuedDrafts.delete(nodeId);
  return undefined;
}

const draftStatusFor = (id: string | undefined) => {
  const receipt = id ? receiptFor(id) : undefined;
  return !receipt ? (id && rooms?.get(id)?.status) || "saved" : receipt.refused ? "rejected" : "queued";
};
let stopWatchingDrain: (() => void) | null = null;

function rememberQueuedDraft(nodeId: string, receipt: QueueReceipt): void {
  queuedDrafts.set(nodeId, receipt);
  stopWatchingDrain ??= onPendingWritesChange(settleDrainedReceipts);
  stopWatchingCards ??= subscribeRecovery(endCarriedReceipts);
}

let stopWatchingCards: (() => void) | null = null;

/** A card left recovery: a refused draft whose words were since accepted stops saying so. */
function endCarriedReceipts(): void {
  for (const [nodeId, receipt] of [...queuedDrafts]) {
    if (!receipt.refused || receiptFor(nodeId)) continue;
    const draft = open.get(nodeId);
    if (draft?.saveStatus === "rejected" && !draft.pending) publish(draft, draftStatusFor(nodeId));
  }
}

/** The queue drained: every waiting receipt's replay has been answered. */
function settleDrainedReceipts(): void {
  if (getPendingCount() !== 0) return;
  for (const [nodeId, receipt] of queuedDrafts) {
    if (receipt.refused) continue;
    const outcome = queuedDraftOutcome(nodeId);
    if (outcome === "saved") queuedDrafts.delete(nodeId);
    const draft = open.get(nodeId);
    if (draft?.saveStatus === "queued") publish(draft, outcome === "saved" ? outcome : draftStatusFor(nodeId));
    if (outcome === "rejected") letGoIfReadOnly(nodeId);
  }
  if ([...queuedDrafts.values()].every((receipt) => receipt.refused)) { stopWatchingDrain?.(); stopWatchingDrain = null; }
}

/** Refused writes to this note already in recovery: not this draft's outcome. */
const refusedWritesTo = (nodeId: string) => getRecoveryWrites()
  .filter((write) => write.rejection !== undefined && targetsEntity(write, "node", nodeId))
  .map((write) => write.id);

/** What a "queued" draft became once the offline queue has drained: "saved"
 *  unless a queued write went to recovery since it was queued (refused, or
 *  stuck and moved there) AND it is a write to this note that was not in
 *  recovery when the draft was queued (its input is then in recovery, not on
 *  the server). A drained queue alone never means saved. "rejected" sticks: dismissing the
 *  recovery copy later does not turn it into "saved". */
export function queuedDraftOutcome(nodeId: string): "saved" | "rejected" | "queued" {
  const queuedDraft = queuedDrafts.get(nodeId);
  // (what a live-editing room waits with is in no queue)
  if (!queuedDraft) return rooms?.get(nodeId)?.status === "queued" ? "queued" : "rejected";
  if (queuedDraft.refused) return "rejected";
  const cards = refusedWritesTo(nodeId).filter((id) => !queuedDraft.earlier.has(id));
  if (getQueuedToRecoveryRevision() !== queuedDraft.recovered && cards.length) {
    queuedDraft.refused = true;
    queuedDraft.cards = cards;
    return "rejected";
  }
  return "saved";
}

/** A person who may only read the note now keeps no refused draft of it: once recovery holds the words, the note is
 *  shown as stored, so later changes arrive. Nothing is let go of that recovery does not hold. Asked whenever either
 *  half can have changed (a save settled, the queue drained, the spaces or the note changed), so their order does not
 *  matter. */
function letGoIfReadOnly(nodeId: string): void {
  const d = open.get(nodeId);
  // Cheap first: the store changes on every keystroke. Only reads: a queued receipt is judged once the queue drains
  // (settleDrainedReceipts), which also publishes the outcome.
  const queued = !!queuedDrafts.get(nodeId)?.refused;
  if (!queued && !(d?.rejected && d.pending === d.rejected)) return;
  const node = getNode(nodeId);
  if (!node || nodeNeedsBody(node) || saves.busy(nodeId) || rooms?.has(nodeId) || noteEditRule.mayEdit(node)) return;
  if (d?.pending) {
    // Refused straight away: the draft still holds the words. (Newer unsent words are sent first, and judged then.)
    if (d.pending !== d.rejected || !recoveryHolding(nodeId, { markdown: d.pending.draft, title: d.pending.title })) return;
  }
  queuedDrafts.delete(nodeId);
  refusedTexts.delete(nodeId);
  failedTexts.delete(nodeId);
  if (d) applyRestoredDraft(d, node.markdown ?? "", node.title ?? "");
}

function letGoOfReadOnlyDrafts(): void {
  for (const id of new Set([...open.keys(), ...queuedDrafts.keys()])) letGoIfReadOnly(id);
}
subscribeSpaces(letGoOfReadOnlyDrafts);
subscribeApp(letGoOfReadOnlyDrafts);

/** The server took a save of the note: of the refusals before it only the newest still stops a send (the refused text
 *  the user is likeliest to type back), and only while recovery holds it. A text whose card went with the taken save is
 *  a change like any other: undone back to, it can bring back a line that save took out, which not sent would be left
 *  only in the editor (#3434). So it is sent, also when it was held back before the card went. */
function endRefusals(nodeId: string): void {
  const held = (title: string, draft: string) => !!recoveryHolding(nodeId, { markdown: draft, title });
  const left = refusedTexts.get(nodeId)?.slice(-1).filter((key) => held(...JSON.parse(key) as [string, string]));
  if (left?.length) refusedTexts.set(nodeId, left); else refusedTexts.delete(nodeId);
  const d = open.get(nodeId);
  if (!d?.pending || d.pending !== d.rejected || held(d.pending.title, d.pending.draft)) return;
  d.rejected = null;
  d.autosave.run(() => { void flushOne(d); });
  publish(d, "unsaved");
}
onNoteSaveTaken(endRefusals);

/** The server already refused exactly this title and text of the note (it is in recovery). */
function wasRefused(nodeId: string, title: string, draft: string): boolean {
  return !!refusedTexts.get(nodeId)?.includes(refusedKey(title, draft));
}

/** Hold a snapshot the server refused: dirty, not sent again by autosave, switch or pagehide, status "rejected".
 *  Only while nothing newer was typed (`revision`) — a newer draft is not replaced. */
function keepAsRejected(d: Draft, pending: PendingSave, revision: number): void {
  if (d.revision !== revision) return;
  d.pending = d.rejected = pending;
  publish(d, "rejected");
}

type FlushOptions = { keepalive?: boolean; retryRejected?: boolean; now?: boolean };

/** False means a write was rejected or could not be persisted; its draft stays
 * recoverable. Also waits for the current node's already-started autosave. */
export function flushPendingSave(opts: FlushOptions = {}): Promise<boolean> {
  const flushed = [...open.values()].map(d => flushOne(d, opts));
  // (a leaving page does not wait; anyone else asks so as to act on the server's text next)
  for (const id of typing?.ids() ?? []) {
    if (opts.keepalive) typing!.send(id);
    else if (typing!.unsent(id)) flushed.push(typing!.settle(id).then((typed) => typed.ok));
  }
  return flushed.length === 1 ? flushed[0] : Promise.all(flushed).then(results => results.every(Boolean));
}

/** What a save of `pending` sends, on top of `base`. */
function patchOf(pending: PendingSave, base: MergeBase | undefined) {
  // A title the draft still shares with its base is not sent: another
  // writer's rename must not be overwritten by a body autosave. Nor is an
  // empty one: it is a title not typed yet (every note has one on the
  // server), and sending it would get the body refused along with it.
  const baseTitle = base?.title ?? pending.node.title ?? "";
  const sendsTitle = pending.title !== baseTitle && pending.title.trim() !== "";
  const baseMarkdown = base?.markdown ?? pending.node.markdown ?? "";
  return {
    sendsTitle, baseMarkdown,
    changes: { ...(sendsTitle ? { title: pending.title } : {}), ...(pending.titleOnly ? {} : { markdown: pending.draft }) },
    options: pending.titleOnly ? {} : { baseMarkdown, basedOnVersion: base?.markdown === baseMarkdown ? base.version : undefined },
  };
}

/** What the draft's unsent text builds on: the text of the save on its way, else the server text it derives from. */
function draftBase(d: Draft): MergeBase | undefined {
  return saves.base(d.id) ?? bases.get(d.id);
}

/** The draft is back to what its row builds on (or to a refused text): a row already made holds text the person
 *  removed, so it is rewritten or taken out at once (the page may be killed before the next row is due). */
function typedBack(d: Draft): boolean {
  const pending = d.pending!;
  const { sendsTitle, baseMarkdown } = patchOf(pending, draftBase(d));
  return (!sendsTitle && pending.draft === baseMarkdown) || wasRefused(d.id, pending.title, pending.draft);
}

/** The save the draft's unsent text will become, for its journal row (draftJournal.ts); null when there is nothing to
 *  keep, false when it must not or cannot be queued. While an earlier save of the note is unsettled it is built on the
 *  text that save carries (the note's write lane sends that one first), as a page-exit save is. */
function journalRequest(d: Draft, hasRow: boolean): WriteRequest | null | false {
  const pending = d.pending;
  // Text the server refused is in recovery and is not sent again, by a row either.
  if (!pending || pending === d.rejected || wasRefused(d.id, pending.title, pending.draft)) return null;
  const { sendsTitle, baseMarkdown, changes, options } = patchOf(pending, draftBase(d));
  // Typed back to the text the save in flight carries: a row already made takes that too, so it never keeps older text.
  if (!sendsTitle && (pending.titleOnly || pending.draft === baseMarkdown) && !(hasRow && saves.busy(d.id))) return null;
  // Text the app itself refuses must not sit in the queue, where the next page would send it: it cannot be kept until
  // its save puts it in recovery.
  if (noteSizeProblem(changes, { markdown: baseMarkdown })) return false;
  return noteWriter.patchRequest(d.id, changes, options) ?? false;
}

/** The draft's newest text goes into its one row of the queue (draftJournal.ts): `typed` soon after a key, `keep` at once
 *  (the draft waits for the note's save in flight, which can take as long as a request may). The save that follows is made
 *  under that row's key; a page that dies first leaves the row for the next page to send. */
function keepTyped(d: Draft, how: typeof draftJournal.typed, now?: boolean): void {
  how(d.id, d.overviewDraft.length + d.overviewTitleDraft.length, (hasRow) => journalRequest(d, hasRow), now);
}

function flushOne(d: Draft, opts: FlushOptions = {}): Promise<boolean> {
  const unsent = d.pending;
  if (!unsent) return saves.settled(d.id) ?? Promise.resolve(true);
  if (unsent === d.rejected && !opts.retryRejected) { draftJournal.drop(d.id); return Promise.resolve(false); }
  const pending = unsent;
  if (opts.retryRejected) refusedTexts.delete(pending.node.id);
  else if (wasRefused(pending.node.id, pending.title, pending.draft)) {
    // Same input the server already refused (it is in recovery): not sent again. The refusal of an earlier save can
    // arrive after this input was typed, while it waited.
    d.autosave.cancel();
    draftJournal.drop(d.id);
    keepAsRejected(d, pending, d.revision);
    closeIfSent(d);
    return Promise.resolve(false);
  }
  d.autosave.cancel();
  const revision = d.revision;
  const nodeId = pending.node.id;
  const stillVisible = () => open.get(nodeId) === d;
  if (stillVisible()) publish(d, "saving");
  // One save per note at a time. While one is unsettled the draft is not taken: typing keeps replacing it, and the
  // newest goes next, on the base that save leaves behind. A page exit (keepalive: the page may be gone before the
  // save in flight settles) and a delete of the note (`now`) do not wait: handed over now, built on that save's text
  // (the note's write lane sends that one first).
  const previous = saves.settled(nodeId);
  const receipts = queuedDrafts;
  if (previous && !opts.keepalive && !opts.now) {
    keepTyped(d, draftJournal.keep);
    const next = () => receipts === queuedDrafts ? flushOne(d, opts) : false;
    return previous.then(next, next);
  }
  d.rejected = d.pending = null;
  // The row its text was kept in while typed (or while it waited) is this save, in its last form.
  const kept = draftJournal.take(nodeId) ?? undefined;
  closeIfSent(d);
  const earlier = saves.base(nodeId);
  const send = async (): Promise<boolean> => {
    const keepalive = !!opts.keepalive;
    let base: MergeBase | undefined = previous && earlier ? earlier : bases.get(nodeId);
    // A retry of a queued write that went to recovery: the server may not have the text this draft is based on. Sent even
    // when nothing was typed since. While recovery holds that text, the write queue sends it from the base that refused
    // save had (writeRecovery.ts withoutRefusedBase); once discarded, from `before`. Either way a server that did store
    // it sees the change it already has, and keeps one copy.
    const receipt = opts.retryRejected ? receiptFor(nodeId) : undefined;
    const unsaved = receipt?.refused ? receipt.before : undefined;
    if (unsaved) {
      // An untyped title is not sent: it would overwrite a rename made on another device.
      const title = titleWasTyped(receipt!) ? unsaved.title : base?.title ?? unsaved.title;
      base = base && recoveryHolding(nodeId, { markdown: base.markdown }) ? { ...base, title } : { ...unsaved, title };
    }
    let saved: ContentNode;
    let queued: boolean;
    let editorTaken: ReturnType<typeof takeEditorChanges> = null;
    try {
      const { sendsTitle, baseMarkdown, changes, options } = patchOf(pending, base);
      // Typed and typed back: the draft is the text the server already has
      // (the base), so there is nothing to save, and a send would be a history
      // point whose text did not change. A forced save (⌘S) lands here too.
      if (!unsaved && !sendsTitle && (pending.titleOnly || pending.draft === (base?.markdown ?? pending.node.markdown ?? ""))) {
        void kept?.drop();
        if (stillVisible() && d.revision === revision) publish(d, draftStatusFor(nodeId));
        return true;
      }
      if (!pending.titleOnly) editorTaken = takeEditorChanges(nodeId, baseMarkdown.length, pending.draft.length);
      const result = await noteWriter.patch(nodeId, changes, { ...options, keepalive, bodyChange: editorTaken?.body, kept });
      saved = result.node;
      queued = result.status === "queued";
    } catch (error) {
      // The writer reports the cause. Keep a failed snapshot for an explicit
      // retry, but never replace a newer draft or change its save indicator.
      if (receipts !== queuedDrafts) return false;
      if (editorTaken) restoreEditorChanges(nodeId, editorTaken.taken, editorTaken.body.carried_anchors);
      failedTexts.set(nodeId, { markdown: pending.draft, title: pending.title });
      if (classifyWriteFailure(error) === "rejected") {
        refusedTexts.set(nodeId, [...refusedTexts.get(nodeId) ?? [], refusedKey(pending.title, pending.draft)].slice(-REFUSED_KEPT));
      }
      keepAsRejected(d, pending, revision);
      return false;
    }
    // Only a server acknowledgement or a durable queue commit reaches here.
    // Switching away and back (resetDraftForNode) showed "saving" for this save and bumped the revision; when
    // nothing newer is unsent or in flight, this save's outcome is still the status.
    const current = open.get(nodeId);
    if (receipts !== queuedDrafts) return true; // The page was reset while the writer was settling.
    if (queued) rememberQueuedDraft(nodeId, {
      recovered: getQueuedToRecoveryRevision(), earlier: new Set(refusedWritesTo(nodeId)),
      before: receipts.get(nodeId)?.before ?? base ?? baseOf(nodeId, pending.node.markdown ?? "", pending.node.title ?? ""),
      // A room keeps the body itself, so the editor's base does not change with a title save.
      sent: { markdown: pending.titleOnly ? bases.get(nodeId)?.markdown ?? "" : pending.draft, title: pending.title },
    });
    else receipts.delete(nodeId);
    if (current && !current.pending && current.saveStatus === "saving" && saves.editorSaves(nodeId) === 1) {
      publish(current, queued ? "queued" : draftStatusFor(nodeId));
    }
    failedTexts.delete(nodeId);
    if (pending.titleOnly) {
      const held = bases.get(nodeId);
      if (held) bases.set(nodeId, { ...held, title: pending.title });
      return true;
    }
    // The server now holds (at least) what we sent: later edits build on it. Its answer said which version that text is (bodyVersions.ts), unless the
    // server merged it with newer text or the save only waits in the queue: its version is then learned when the queue sends it (withBaseVersion).
    bases.set(nodeId, baseOf(nodeId, pending.draft, pending.title));
    if (!queued) {
      lastAcceptedBody.set(nodeId, pending.draft);
    }
    // A three-way merge may return a body that includes ANOTHER writer's
    // changes — reflect it so the editor doesn't silently diverge. Only if
    // the user is still on this node and hasn't typed again since, and the page does not show a room's text: a record a
    // closed tab left was taken up meanwhile (draftRoomHold resumeLeftRooms) and its hold owns what is shown until it is
    // handed back, which then merges onto the note as it is.
    if (bodyKeeper(nodeId) === "room") return true;
    if (!keepalive && stillVisible() && !d.pending && d.revision === revision &&
      saved && typeof saved.markdown === "string" && saved.markdown !== pending.draft && d.composing.size > 0) {
      // An IME composition is open: the merged text waits for its end like any outside text (setEditorComposing);
      // the store row already holds it (the writer settled the field with the answer).
      remoteSkipped.add(nodeId);
      addToast(t("This note also changed somewhere else while you were typing. Both changes are kept; please check the result."), "info");
    } else if (!keepalive && stillVisible() && !d.pending && d.revision === revision &&
      saved && typeof saved.markdown === "string" && saved.markdown !== pending.draft) {
      const merged = saved.markdown;
      d.overviewDraft = merged;
      publish(d, d.saveStatus);
      bases.set(nodeId, baseOf(nodeId, merged, pending.title));
      setData((current) => withNoteText(current, nodeId, merged));
      // P0-4 conflict UX: the server replayed our edit onto ANOTHER
      // writer's copy — say so instead of silently morphing the text.
      addToast(t("This note also changed somewhere else while you were typing. Both changes are kept; please check the result."), "info");
    }
    return true;
  };
  const saving = saves.track(nodeId, send, { markdown: pending.draft, title: pending.title });
  // applyRemoteNode skips a note that is dirty or mid-save, so a body another
  // device saved meanwhile never reached the draft. Look again once this save
  // has settled (after noteSaves released the note), if nothing was typed since, or a newer row was skipped
  // (a reseed bumps the revision without typing).
  // A page-exit (keepalive) save too: the page may stay (background, bfcache) and still shows the old row.
  void saving.then((ok) => {
    // A body can be evicted and reloaded into a new view during this save.
    const current = open.get(nodeId);
    if (ok && (!pending.titleOnly || typing) && receipts === queuedDrafts && current && !current.pending && (current.revision === revision || remoteSkipped.has(nodeId))) applyRemoteNode(getNode(nodeId) ?? null);
  }).catch(() => {});
  return saving;
}

/** A piece of work on one note that may finish after the user moved on (an
 *  upload, a created page, a split, a restore). Begin it before the first
 *  await; afterwards it says whether the editor still shows the note and
 *  whether anything was typed since, and lands the result in the right note. */
export type NoteSession = {
  readonly nodeId: string;
  /** The editor still shows this note. */
  shown(): boolean;
  /** The editor still shows this note, nothing was typed since the session
   *  began, and it holds no unsaved input. */
  untouched(): boolean;
  /** Change the note's text wherever it is now (editNoteText). */
  edit(change: (body: string) => string): Promise<NoteTextEdit>;
  /** The server now holds `markdown` (and `title`) for this note: show it in the
   *  editor only if untouched(). Text typed meanwhile stays, and its next save
   *  merges onto it. Another note in the editor is never touched. */
  adopt(markdown: string, title?: string): void;
};

export function beginNoteSession(nodeId: string): NoteSession {
  const d = open.get(nodeId);
  const revision = d?.revision;
  const roomText = rooms?.get(nodeId)?.text;
  const shown = () => open.has(nodeId);
  // (typed words queued for later do not count, as a queued save does not)
  const typedNotQueued = () => !!typing?.unsent(nodeId) && typing.status(nodeId) !== "queued";
  const untouched = () => !!d && open.get(nodeId) === d && d.revision === revision && !d.pending && rooms?.get(nodeId)?.text === roomText && !typedNotQueued();
  return {
    nodeId, shown, untouched,
    edit: (change) => editNoteText(nodeId, change),
    adopt(markdown, title) {
      // An active editor receives a rewrite through its ordered room stream, including any intervening typing.
      if (d && bodyKeeper(nodeId) !== "room" && untouched()) applyRestoredDraft(d, markdown, title ?? d.overviewTitleDraft);
    },
  };
}

/** Change a note's text wherever it is. When the editor shows the note, the
 *  edit goes into its draft and autosaves like typing. Otherwise it is saved
 *  directly, after the note's earlier saves, merged onto the server's copy.
 *  For work that finishes after the user moved on (an upload, a created
 *  page): its result still belongs in the note it was started from.
 *
 *  "applied": in the draft, or accepted / durably queued (an edit that
 *  changes nothing writes nothing). "missing": the note's text is not here to
 *  edit (removed, or a body never loaded) — nothing was reported yet.
 *  "refused": the save was refused; the writer has already reported it. */
type NoteTextEdit = "applied" | "missing" | "refused";
export function editNoteText(nodeId: string, edit: (body: string) => string): Promise<NoteTextEdit> {
  const state = open.get(nodeId);
  if (state) {
    const next = edit(state.overviewDraft);
    if (next !== state.overviewDraft) {
      const editInRoom = rooms?.get(nodeId)?.edit;
      if (editInRoom) return Promise.resolve(editInRoom(next) ? "applied" : "refused");
      typeIntoDraft(nodeId, { markdown: next });
    }
    return Promise.resolve("applied");
  }
  const previous = saves.settled(nodeId);
  const editing = (async (): Promise<NoteTextEdit> => {
    if (previous) await previous;
    const node = getNode(nodeId);
    const base = bases.get(nodeId)?.markdown ?? (node && !nodeNeedsBody(node) ? node.markdown ?? "" : null);
    if (base === null) return "missing";
    const edited = edit(base);
    if (edited === base) return "applied";
    const markdown = edited;
    try {
      const saved = await noteWriter.patch(nodeId, { markdown }, { baseMarkdown: base });
      failedTexts.delete(nodeId);
      if (bases.has(nodeId)) bases.set(nodeId, baseOf(nodeId, markdown, saved.node.title ?? ""));
      return "applied";
    } catch {
      failedTexts.set(nodeId, { markdown });
      return "refused"; // the writer reported it
    }
  })();
  void saves.track(nodeId, () => editing.then((result) => result === "applied"));
  return editing;
}

/** Ends the queue receipt the note has now (the server has since accepted something that replaces it); a receipt made after
 *  this call keeps its own. */
export function queueReceiptEnding(nodeId: string): () => void {
  const before = queuedDrafts.get(nodeId);
  return () => { if (before && queuedDrafts.get(nodeId) === before) queuedDrafts.delete(nodeId); };
}

/** Save a body edited outside the overview editor (a canvas card) as one of
 *  the note's saves: after its earlier saves, merged onto the server's copy
 *  from `base` — the text that editor started from — so another writer's
 *  newer lines are kept rather than overwritten. Rejects when refused; the
 *  writer has reported it. */
export function saveNoteBody(nodeId: string, markdown: string, base: string, options: { keepalive?: boolean } = {}): Promise<void> {
  const session = beginNoteSession(nodeId);
  // Hand the write to the writer now, not after the note's earlier saves: its
  // lane orders the requests anyway, and a page-exit (keepalive) save is
  // protected for exit only once the writer has it. The card brings its own
  // base, so it needs nothing from those saves.
  const writing = noteWriter.patch(nodeId, { markdown }, { baseMarkdown: base, keepalive: options.keepalive });
  const saving = (async () => {
    let saved: Awaited<typeof writing>;
    try { saved = await writing; }
    catch (error) { failedTexts.set(nodeId, { markdown }); throw error; }
    failedTexts.delete(nodeId);
    // The overview editor showing this note with a clean draft shows the
    // merged body. Never while one of its own saves is still to be sent or in
    // flight: that save reads its base when sent, and moving the base (or the
    // draft) under it would make the server read the card's lines as deleted
    // by the editor. Then the editor's save merges onto this one instead.
    if (session.untouched() && !saves.editorSaves(nodeId)) session.adopt(saved.node.markdown ?? markdown, saved.node.title ?? undefined);
  })();
  void saves.track(nodeId, () => saving.then(() => true, () => false));
  return saving;
}

/** Before ending this page's account session, wait for the editor's current
 * draft and already-started saves, then confirm the local snapshot. The caller
 * keeps editing/navigation blocked until sign-out settles. False means the
 * writer already reported a refused save; newer input cancels this attempt. */
export async function prepareEditorForExit(): Promise<boolean> {
  const revision = draftRevision;
  const waiting = [...saves.all().map(([, saving]) => saving), flushPendingSave({ retryRejected: true }), rooms?.settle().then((unstored) => !unstored.length) ?? true,
    ...typing?.ids().map((id) => typing.settle(id).then((typed) => typed.ok)) ?? []];
  if (!(await Promise.all(waiting)).every(Boolean)) return false;
  try { await flushLocalDbSync(); }
  catch (cause) { throw new WriteStorageError(cause); }
  if (draftRevision !== revision) {
    throw new WriteActionError(t("Your note changed while preparing to sign out. Review it and try again."));
  }
  return true;
}

/** After the server ended the session (lib/signOut), before the reload. Not for a sign-out called off. */
export function forgetStoredRoomText(): void { rooms?.signedOut(); }
// (another tab's sign-out ends this one's session too, and this page does not reload)
onSignOutElsewhere(forgetStoredRoomText);

/** What may happen to the page after the editor's text was made safe, for a
 *  reload the person asked for (the new-version button) or a stale-chunk
 *  reload. The question is "does any text live ONLY in memory?":
 *  - safe: every save the server (or the durable offline queue) accepted, or
 *    its text sits in recovery, which a reload keeps (`recovered`: titles of
 *    the notes whose text is there, for one plain sentence to the person);
 *  - memory-only: a save failed and no recovery entry that survives a reload
 *    holds its text (`text` is null when the writer kept it elsewhere);
 *  - local-queue: the local copy does not answer while changes still wait in
 *    its queue;
 *  - typing: the note changed while this was checking.
 *  Sign-out keeps the stricter prepareEditorForExit. */
export type ReloadGate =
  | { kind: "safe"; recovered: string[] }
  | { kind: "memory-only"; notes: { title: string; text: string | null }[] }
  | { kind: "local-queue"; waiting: number }
  | { kind: "typing" };

export async function prepareEditorForReload(): Promise<ReloadGate> {
  const revision = draftRevision;
  const started = saves.all();
  // A refused draft is not sent again (flushPendingSave without retryRejected):
  // the server already said no, and its text is judged by recovery below.
  for (const d of open.values()) if (d.pending) started.push([d.id, flushOne(d)]);
  const results = await Promise.all(started.map(([nodeId, saving]) =>
    saving.then((ok) => ({ nodeId, ok }), () => ({ nodeId, ok: false }))));
  // A note in a live-editing room: its text is stored by the room, so wait for the room to say it has.
  for (const unstored of await rooms?.settle() ?? []) {
    // (what this device holds until the server has it comes back after the reload: draftRoomHold resumeLeftRooms)
    if (unstored.kept) { results.push({ nodeId: unstored.nodeId, ok: true }); continue; }
    failedTexts.set(unstored.nodeId, { markdown: unstored.text });
    results.push({ nodeId: unstored.nodeId, ok: false });
  }
  for (const nodeId of typing?.ids() ?? []) {
    const { ok, text } = await typing!.settle(nodeId);
    if (!ok) { failedTexts.set(nodeId, { markdown: text }); results.push({ nodeId, ok: false }); }
  }
  // Typed (or switched notes) meanwhile: what is unsent now is not a verdict.
  if (draftRevision !== revision) {
    console.warn("[reload] blocked: the open note changed while preparing");
    return { kind: "typing" };
  }

  const unsaved = new Map<string, { markdown: string; title?: string }>();
  for (const { nodeId, ok } of results) {
    const text = failedTexts.get(nodeId);
    if (!ok) unsaved.set(nodeId, text ?? { markdown: "" });
  }
  for (const d of open.values()) if (d.pending) unsaved.set(d.id, { markdown: d.pending.draft, title: d.pending.title });

  const recovered: string[] = [];
  const lost: { title: string; text: string | null }[] = [];
  for (const [nodeId, text] of unsaved) {
    const title = getNode(nodeId)?.title || text.title || "";
    if (text.markdown !== "" && recoveryHolding(nodeId, text)) { recovered.push(title); continue; }
    console.warn("[reload] blocked: note text exists only in memory", { noteId: nodeId });
    lost.push({ title, text: text.markdown === "" && !text.title ? null : text.markdown });
  }
  if (lost.length) return { kind: "memory-only", notes: lost };

  // The local copy is only a cache of what the server holds plus the queue of
  // offline changes. Without a copy (or while it restarts) there is no queue
  // to be behind, so a failed flush matters only when changes wait in it.
  if (!runsWithoutLocalCopy()) {
    try { await flushLocalDbSync(); }
    catch (cause) {
      const waiting = getPendingCount();
      if (waiting > 0) {
        console.warn("[reload] blocked: local copy did not answer while changes wait in its queue", { waiting, cause });
        return { kind: "local-queue", waiting };
      }
    }
  }
  if (draftRevision !== revision) {
    console.warn("[reload] blocked: the open note changed while preparing");
    return { kind: "typing" };
  }
  return { kind: "safe", recovered };
}

// Registered when this module loads, not fetched at reload time: after a
// deploy the page's own code-split files are gone from the server, so an
// import() then fails and the gate could never answer. A page without this module has no draft.
setBeforeChunkReload(prepareEditorForReload);

/** Manual save (⌘S / button) of `nodeId`'s editor forces a flush of its
 *  state through the same single save path as autosave/switch/pagehide. */
export async function saveDraft(nodeId: string): Promise<void> {
  const d = open.get(nodeId);
  const node = getNode(nodeId);
  if (!d || !node || (d === overview && getAppState().selectedId !== nodeId && d.views === 1)) return;
  snapshot(d, node);
  if (bodyKeeper(nodeId) === "record") await settleNoteSaves(nodeId, { retryRejected: true });
  else await flushOne(d, { retryRejected: true });
}

/** A restore changes the body in place (same node id), so the draft-reset
 *  path — keyed on id — never fires. Push the restored content into the
 *  editor drafts explicitly, dropping any stale pre-restore snapshot. */
function applyRestoredDraft(d: Draft, markdown: string, title: string): void {
  d.revision = ++draftRevision;
  d.autosave.cancel();
  draftJournal.drop(d.id);
  d.pending = d.rejected = null;
  bases.set(d.id, baseOf(d.id, markdown, title));
  d.overviewDraft = markdown;
  d.overviewTitleDraft = title;
  if (bodyKeeper(d.id) === "record") {
    if (!typing!.unsent(d.id)) typing!.adopt(d.id, markdown);
    // (kept first: the closing record's words are not laid over the newer text)
    else { kept.add(d.id); typing!.leave(d.id); typing!.forget(d.id); }
  }
  publish(d, draftStatusFor(d.id));
}

/** The editor of `nodeId` opened (true) or closed (false) an IME composition. While it is open no outside text
 *  reaches the draft (applyRemoteNode, a merged answer): replacing text under a composition cuts it, and the
 *  composing keystrokes would then write the draft over the outside text. A text that had to wait is offered again
 *  the moment the composition ends, the way a row skipped during a save is offered once the save settles. */
export function setEditorComposing(nodeId: string, composing: boolean, owner: symbol): void {
  const d = open.get(nodeId);
  if (!d) return;
  if (composing) { d.composing.add(owner); return; }
  if (!d.composing.delete(owner) || d.composing.size) return;
  compositionOver(d);
  if (remoteSkipped.has(nodeId) && !d.pending && !saves.busy(nodeId)) applyRemoteNode(getNode(nodeId) ?? null);
}

function compositionOver(d: Draft): void {
  for (const wake of d.composed.splice(0)) wake();
}

// ── a live-editing room keeps the body (modules/collab, experiment) ────────────
// While a note is in a room, its text is the room's: every keystroke and every other person's change goes through the room,
// which stores the text as ordinary body saves. Meanwhile the draft only SHOWS that text: no autosave of the body, no adopting a
// row the sync brings (it would put an older stored text over the editor's newer one). The title still saves as always.
// Leaving the room hands the body back to the ordinary path, or, when the room has stored it, simply lets go. All of that is in
// draftRoomHold.ts, loaded with live editing and never at boot; it installs `rooms` here, and this file only asks it.
type RoomHolds = {
  /** Whether a room keeps this note's body; if so, `markdown` (a keystroke) is taken as the room's text and true is returned. */
  type(nodeId: string, markdown: string): boolean;
  has(nodeId: string): boolean;
  get(nodeId: string): { edit?: (text: string) => boolean; text: string; status: RoomSaveStatus } | undefined;
  /** Waits for every room to store its editor's text; the texts it could not (`kept`: this device holds them past a reload). */
  settle(nodeId?: string): Promise<{ nodeId: string; text: string; kept?: boolean }[]>;
  /** The sign-out is granted: what need not stay on this device goes. */
  signedOut(): void;
};
let rooms: RoomHolds | null = null;

/** A room let go of the note: the typing record takes the body over, on `base`, the text the server has. A record starts only on a
 *  text the server is known to have had (`read`): it refuses typing made on any other. Else the draft's own saves keep the body,
 *  and the server merges it from `base`. */
function takeOver(nodeId: string, base: string, read: boolean): void {
  const draft = open.get(nodeId);
  if (!typing || !draft || bodyKeeper(nodeId) !== "draft") return;
  if (!read) { kept.add(nodeId); return; }
  typing.join(nodeId, base, todayId(), true);
  // (the "unsaved" the room left is not the draft's own to finish: what it has to save from here on is the record's to say)
  if (!draft.pending && !saves.editorSaves(nodeId)) publish(draft, draftStatusFor(nodeId));
}

/** A left room's typing is on the device as a record (draftRoomHold.ts), and shows as `text`: the editor goes on with that
 *  record, `writer`'s; a note no editor shows has it sent. `base`: a text the server has. True once the server has it (a note no editor
 *  shows: once it is on the device, which nothing waits on). */
async function recorded(nodeId: string, writer: string, text: string, base: string, letGo: () => void): Promise<boolean> {
  const draft = open.get(nodeId);
  if (!typing || !draft) { letGo(); await typing?.sendLeft(nodeId); return true; }
  bases.set(nodeId, baseOf(nodeId, base, bases.get(nodeId)?.title ?? draft.overviewTitleDraft));
  typing.join(nodeId, text, todayId(), true, writer);
  void typing.opened(nodeId).then(letGo);
  if (!draft.pending && !saves.editorSaves(nodeId)) publish(draft, draftStatusFor(nodeId));
  // (queued on the device is not enough here: the room's settle answers for the server)
  return (await typing.settle(nodeId)).ok && !typing.unsent(nodeId);
}

/** What draftRoomHold.ts reads and moves of this draft. Nothing else uses it. */
export const roomSeam = {
  bases,
  takeOver,
  recorded,
  /** The typing record holds words of the note the server has not taken. Right once the editor's record is open (`typingOpened`). */
  unsentTyping: (nodeId: string): boolean => !!typing?.unsentRecorded(nodeId),
  typingOpened: (nodeId: string): Promise<void> => typing?.opened(nodeId) ?? Promise.resolve(),
  /** A room takes the note's body: the record closes, and what it has not sent goes as a gone page's does. */
  handOver(nodeId: string): void { typing?.leave(nodeId); },
  /** Sends what is typed and unsent now; resolves when that save (or the one already under way) has its answer. */
  sendNow(nodeId: string): Promise<unknown> {
    sendNoteEditsNow(nodeId);
    return saves.settled(nodeId) ?? Promise.resolve();
  },
  /** Null when no IME composition is open on the note's draft; otherwise resolves when it is over. `show` and `adopt` with
   *  any text but the editor's own are for between compositions only (setEditorComposing): ask this, with nothing awaited
   *  between the null and the call. */
  composing(nodeId: string): Promise<void> | null {
    const draft = open.get(nodeId);
    return draft?.composing.size ? new Promise((resolve) => draft.composed.push(resolve)) : null;
  },
  /** The room's text is what the note's draft shows. */
  show(nodeId: string, markdown: string) {
    const draft = open.get(nodeId);
    if (!draft) return;
    draft.overviewDraft = markdown;
    publish(draft, draft.saveStatus);
  },
  /** The server's text replaces what a left room's hold showed; a title still to be saved stays. */
  adopt(nodeId: string, markdown: string, read: boolean) {
    const draft = open.get(nodeId);
    if (!draft) return;
    bases.set(nodeId, { markdown, title: bases.get(nodeId)?.title ?? draft.overviewTitleDraft });
    takeOver(nodeId, markdown, read);
    draft.overviewDraft = markdown;
    publish(draft, draft.pending ? draft.saveStatus : draftStatusFor(nodeId));
  },
  refresh(nodeId: string) {
    const draft = open.get(nodeId);
    if (draft && !draft.pending && !saves.editorSaves(nodeId)) publish(draft, draftStatusFor(nodeId));
  },
  install(holds: RoomHolds): void { rooms = holds; },
};

/** The open note's row changed in the store (sync delta, SSE, another tab, an
 *  agent). With no unsaved input, show the newer server text instead of
 *  keeping a stale copy (GAP-186). With unsaved input, keep the draft: its save
 *  carries the right base, and a merged reply is pushed in by flushPendingSave.
 *
 *  The one rule for outside text at the editor (owner report 2026-11-19): text older than what this editor has
 *  sent or had accepted for the note never reaches the draft. Sent: while a save is unanswered nothing outside is
 *  taken. Accepted: the save's answer carries its event position, and from the moment its headers arrive no answer read
 *  before it reaches the store (lib/data/writePositions.ts takeAnswer, by position, not by the server's clock); on the
 *  ways in that go through that door (a sync answer, a whole or slim bootstrap, a single read), a field with an edit
 *  still waiting for its answer is kept over the copy (storeOps.serverCopyOver). A block restore and a version restore
 *  (blockChildWriter, noteHistoryWriter) put the server's row in the store without the door: a known limit, listed in
 *  docs/agents/decisions-core-sync.md. */
export function applyRemoteNode(node: ContentNode | null): void {
  if (node && bodyKeeper(node.id) === "room") return; // the room's text is newer than any row the store holds
  const base = node ? bases.get(node.id) : undefined;
  const state = node && open.get(node.id);
  if (!node || !state || !base) return;
  const title = node.title ?? "";
  const markdown = refusedBody(node.id, node.markdown ?? "", title);
  const busy = state.pending || state.composing.size || saves.busy(node.id) || nodeNeedsBody(node);
  if (busy || typing?.unsent(node.id)) {
    if (!nodeNeedsBody(node) && (markdown !== base.markdown || title !== base.title)) remoteSkipped.add(node.id);
    else remoteSkipped.delete(node.id);
    // held back by typing alone: another page may have sent those words meanwhile (it took the queue's row), and nothing here
    // would say so. Asked of the device, and offered again once nothing is unsent.
    if (!busy && remoteSkipped.has(node.id)) {
      void typing!.unsentNow(node.id).then((still) => { if (!still && remoteSkipped.has(node.id)) applyRemoteNode(getNode(node.id) ?? null); }, () => {});
    }
    return;
  }
  remoteSkipped.delete(node.id);
  // The shown draft decides, not the base: a draft that fell behind its base
  // (the base follows the saves, the draft followed the editor) is healed here,
  // otherwise the next save would send the old text over the newer one.
  if (markdown === state.overviewDraft && title === state.overviewTitleDraft) {
    bases.set(node.id, baseOf(node.id, markdown, title));
    return;
  }
  if (markdown === base.markdown && title === base.title) return;
  applyRestoredDraft(state, markdown, title);
}

/** Test seam — module state would otherwise leak between tests in a file. Registered below: a test no longer calls it itself. */
export function __resetDraftStateForTests(): void {
  draftRevision++;
  for (const d of open.values()) { d.autosave.cancel(); compositionOver(d); }
  open.clear();
  typing?.clear();
  kept.clear();
  subscribers.forEach(listeners => listeners.forEach(notify => notify()));
  overview = releaseOverview = undefined;
  remoteSkipped.clear();
  queuedDrafts = new Map();
  stopWatchingDrain?.(); stopWatchingDrain = null;
  stopWatchingCards?.(); stopWatchingCards = null;
  bases.clear();
  lastAcceptedBody.clear();
  refusedTexts.clear();
  failedTexts.clear();
  saves.clear();
}
registerModuleState({ name: "draftActions", scope: "page", clear: __resetDraftStateForTests });
