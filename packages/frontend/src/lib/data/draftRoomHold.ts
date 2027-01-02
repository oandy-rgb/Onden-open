// A live-editing room keeps the open note's body (modules/collab, experiment): the hand-over between the room and the draft.
// Loaded with live editing (lib/data index loadCollabChannel), and at boot only when a left room's record waits
// (writeQueue takeInLeftWrites). The draft's own side (no autosave of a held body, no adopting a synced row, waiting at sign-out
// and reload) stays in draftActions.ts, which owns the state through `roomSeam`.

import { ChangeSet, Text } from "@codemirror/state";
import { getNode, type RoomSaveStatus } from "../appStore";
import { changedSpan } from "../changedSpan";
import { nodeNeedsBody } from "../api";
import { registerDictionary, t } from "../i18n";
import { onPageHide } from "../pageHide";
import { randomUUID } from "../uuid";
import { collabChannel, handBackFailure } from "./collabChannel";
import { addToList, askAboutLeft, leftRecords, typedSince, type LeaveVerdict, type RoomLeft } from "./roomLeave";
import { keepsRoomTyping, roomTypingTail, type RoomTyping } from "./typingRecord";
import { registerModuleState } from "../moduleState";
import { keepWordsAndTell } from "./keptWords";
import { recoveryHolding } from "./writeRecovery";
import { readOverviewDraft, roomSeam, saveNoteBody, settleNoteSaves, typeIntoDraft } from "./draftActions";
import { ROOM_LEFT_ZH_TW } from "./strings.zh-TW";

// (taken up at boot, before or without live editing's own wording: the notices below bring theirs)
registerDictionary("zh-TW", ROOM_LEFT_ZH_TW);

/** Whether the editor shows this note now. */
const shows = (nodeId: string) => readOverviewDraft(nodeId) !== null;

/** Resolves once no IME composition is open on the note. Every text that is not the editor's own waits for this before it
 *  reaches the draft: the editor keeps its old text while composing, and its next key would delete what came in. */
async function betweenCompositions(nodeId: string): Promise<void> {
  for (let busy; (busy = roomSeam.composing(nodeId)); ) await busy;
}

type RoomHeld = { nodeId: string; text: string; leaving?: string; edit?: (text: string) => boolean; status: RoomSaveStatus; settle?: () => Promise<boolean>;
  /** The room is gone and what it never confirmed is being brought to the server (roomLeave.ts): resolves when it is over. */
  settling?: Promise<boolean>;
  /** After the editor left the room: what this device would have to bring to the server. */
  left?: RoomLeft;
  /** Set at release: the record may bring others' words in (RoomHold.release). */
  carry?: boolean;
  /** The room's editor was this page's, so its list is this page's to add to (roomLeave.ts). Not so for a record taken up:
   *  `shown` is the text it came with, and what is typed here is this page's own, outside that list. */
  made: boolean;
  shown?: string;
  /** This page's own typing on `shown`. */
  typed?: ChangeSet;
  /** The record this page writes: the room's list (roomLeave.ts), or the tail of a typing record (`tail`). */
  record?: { key: string; take?: () => RoomLeft | null; timer?: ReturnType<typeof setTimeout>; text?: string; tail?: ReturnType<typeof roomTypingTail> };
  /** The text is in a typing record on this device: it outlives the page. */
  recorded?: boolean };
const holds = new Map<string, RoomHeld>();
// (a note keeps its record after the room is gone, so the page's way out is watched here and not per room)
onPageHide(() => holds.forEach((held) => writeNow(held)));

const WRITE_EVERY_MS = 300;
const SETTLE_WAIT_MS = 8000;
const RETRY_MS = [500, 1000, 2000, 5000];
const retryLater = (tries: number) => new Promise((resolve) => setTimeout(resolve, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]));
// (read at the call: collabChannel imports this file)
const server = () => ({ handBack: collabChannel.handBack, current: collabChannel.current, failure: handBackFailure });

/** `held.left` as it goes to the device. Once the room is gone the maker's typing is put in the list first. While the
 *  session is still handing over (`leaving`) it stays outside: this page saves it the ordinary way when the room has
 *  stored the rest, so no other page may bring it. */
function listed(held: RoomHeld): RoomLeft {
  return held.left = held.made && held.leaving === undefined ? addToList(held.left!) : held.left!;
}

/** The person's sign-out has been granted, here or in another tab: a record stays for their own unstored words alone.
 *  Until this page is in a room again, which takes a session. */
let signedOut = false;
/** A record holds the whole note. Signed out, one without words of this person's own is of no use to them: there is nothing
 *  of theirs to bring, and others' words are their pages' to keep (askAboutLeft). */
const useless = (left: RoomLeft) => signedOut && !left.own;

/** Whether what is `left` goes as a typing record (typingRecord.ts): only words of this person own. A record of others' words alone
 *  (their pages keep those) stays a list. */
const asTyping = (left: RoomLeft): boolean => !!left.typing && left.own && keepsRoomTyping();

/** `left` as a typing record, under the writer its room knows, so that the room can still be handed it; what was typed outside the list
 *  becomes its last edit (this page's own writer, and its to add), numbered on from the edits that writer had made. */
function typingOf(left: RoomLeft, carry = false): RoomTyping {
  const all = addToList(left);
  const { epoch, base, heads, edits: since, born } = all.typing!;
  return {
    writer: all.clientId, base, heads, edits: [...since, ...all.pending as RoomTyping["edits"]], born, screen: all.end,
    room: { epoch, version: all.version }, numbered: all.graph!.made, ...(all.own ? {} : { theirs: true }), ...(carry ? { carry } : {}),
  };
}

/** Writes the record of `held` (what it would take to bring its text to the server from another page). */
function keepRecord(held: RoomHeld, left: RoomLeft): void {
  // (a record another page left goes on under a writer of its own, below: that page may still write where its writer does)
  if (held.made && asTyping(left)) {
    // (the list kept while only others' words waited gives way)
    if (held.record && !held.record.tail) dropRecord(held);
    const record = held.record ??= { key: left.clientId };
    record.tail ??= roomTypingTail(held.nodeId);
    record.text = record.tail.keep(typingOf(left)) ? left.text : undefined;
    return;
  }
  // (a record taken up is on the device already; this page has something of its own to keep only once it typed)
  if (useless(left) || (!held.made && left.text === held.shown)) { dropRecord(held); return; }
  const record = held.record ??= { key: held.made ? left.clientId : randomUUID() };
  record.text = leftRecords.put(record.key, left) ? left.text : undefined;
}

/** Rewrites the record of `held`, of either form, as a list-less one that holds `text` for the person: no page may place what this
 *  one is about to save the ordinary way. A device that does not take that keeps the record as it was. Returns the key the record
 *  goes by until `drop`, which takes all of it off the device; null where there is none. */
function keepForSaving(held: RoomHeld, text: string, base: string): { key: string; drop(): void } | null {
  const { record, left } = held;
  if (!record || !left) return null;
  clearTimeout(record.timer);
  held.record = undefined;
  const { key, tail } = record;
  if (!leftRecords.put(key, { ...left, pending: [], typing: undefined, since: null, base, end: base, text })) {
    return { key, drop: () => tail ? tail.drop() : leftRecords.drop(key) };
  }
  tail?.drop();
  return { key, drop: () => leftRecords.drop(key) };
}

function writeNow(held: RoomHeld, always = false): void {
  const record = held.record;
  if (!record || (!record.timer && !always) || holds.get(held.nodeId) !== held) return;
  clearTimeout(record.timer);
  record.timer = undefined;
  const left = record.take?.();
  if (left) keepRecord(held, left);
}

/** Writes `take()` to the record now if there is none yet, otherwise within WRITE_EVERY_MS (and at once when the page is
 *  hidden): the record holds whole texts, too much to write on every key. */
function scheduleRecord(held: RoomHeld, take: () => RoomLeft | null): void {
  if (held.record?.timer) { held.record.take = take; return; }
  if (!held.record) {
    const left = take();
    if (left) keepRecord(held, left);
  }
  if (!held.record) return;
  held.record.take = take;
  held.record.timer = setTimeout(() => writeNow(held), WRITE_EVERY_MS);
}

function dropRecord(held: RoomHeld): void {
  const record = held.record;
  if (!record) return;
  clearTimeout(record.timer);
  if (record.tail) record.tail.drop();
  else leftRecords.drop(record.key);
  held.record = undefined;
}

roomSeam.install({
  type(nodeId, markdown) {
    const held = holds.get(nodeId);
    if (!held) return false;
    if (!held.made && markdown !== held.text) {
      const change = ChangeSet.of(changedSpan(held.text, markdown), held.text.length);
      held.typed = held.typed?.compose(change) ?? change;
    }
    held.text = markdown;
    if (held.leaving !== undefined) held.status = "unsaved";
    roomSeam.show(nodeId, markdown);
    // no longer in the room: what is typed now is only here until the server has it
    if ((held.settling || held.leaving !== undefined) && held.left) {
      held.left = typedSince(held.left, markdown);
      scheduleRecord(held, () => listed(held));
    }
    if (held.leaving !== undefined) roomSeam.refresh(nodeId);
    return true;
  },
  signedOut() {
    signedOut = true;
    // what this page still had to write goes first, so a record is judged by what it holds now
    holds.forEach((held) => writeNow(held));
    // (only as it was read: the tab that writes it may have added words of its own since)
    for (const [key, left] of leftRecords.entries()) if (useless(left)) leftRecords.drop(key, left);
  },
  get: nodeId => holds.get(nodeId),
  has: (nodeId) => holds.has(nodeId),
  async settle(nodeId) {
    const targets = [...holds.values()].filter(held => nodeId === undefined || held.nodeId === nodeId);
    const results = await Promise.all(targets.map(async held => {
      const before = held.text;
      // In the room, `held.text` moves with what others type, and the session says whether this person typed (`settle`).
      // Once the editor has left it, only this person's typing moves it, from the text the room was left with.
      const inRoom = !!held.settle && held.leaving === undefined && !held.settling;
      const unchanged = () => inRoom ? held.leaving === undefined || held.leaving === held.text : before === held.text;
      let saved = held.settle ? await held.settle() : held.status === "saved";
      if (!saved && held.settling) {
        saved = await Promise.race([held.settling, new Promise<boolean>(resolve => setTimeout(resolve, SETTLE_WAIT_MS, false))]);
        if (saved) return { held, ok: unchanged(), over: true };
      }
      writeNow(held);
      return { held, ok: saved && unchanged(), over: false };
    }));
    return results.filter((r) => !r.ok || (!r.over && r.held.leaving !== undefined && r.held.leaving !== r.held.text))
      // (a record taken up and not typed on is still on the device as it was found)
      .map((r) => ({ nodeId: r.held.nodeId, text: r.held.text, kept: r.held.recorded || r.held.record?.text === r.held.text || r.held.shown === r.held.text }));
  },
});

export type RoomHold = {
  /** What the room says about storing the text: "unsaved" (not even in the room yet), "saving" (the room has it, the note does not),
   *  "queued" (either of the two, and the room cannot be reached: kept on this device until it can), "saved" (the note holds it). Never
   *  "saved" from anything but the server's word. */
  status(status: Exclude<RoomSaveStatus, "held">): void;
  /** Freeze the text covered by this session before a reopened editor can type. `left`: what it had at that moment. */
  handoff(left: RoomLeft): void;
  /** Route an edit from outside the editor through the same update stream as typing. */
  onEdit(edit: (text: string) => boolean): void;
  /** Waits until the room has stored this editor's text (or gives up): a sign-out or reload may not leave before. False
   *  also when the person typed while it waited. */
  onSettle(settle: () => Promise<boolean>): void;
  /** What a later page would need if this one ended now (null: the room has confirmed everything). Kept on this device. */
  keep(take: (() => RoomLeft | null) | null): void;
  /** Writes what `keep` was given now, before typing goes to the room: the device's copy is never behind the room's, which
   *  is only in the server's memory until it stores. */
  keepNow(): void;
  /** The room is over for this note. `stored`: the room has stored the departing editor’s text. Otherwise the
   *  text goes back to ordinary saving, merged onto `base`: the text before its first unpersisted edit.
   *  Without one the row the store holds is used, which the sync may have moved past what this editor has.
   *  `left`: changes of its own the room never said it stored. The note stays held until the server has them or it is
   *  known that they cannot be placed (roomLeave.ts); nothing is saved the ordinary way before that.
   *  `carry`: others' words on the screen that the note lacks may be saved with this person's, under their own writers
   *  (spine/typingMarks.ts `carry`), so that their writers' own delivery adds nothing. */
  release(how: { stored: boolean; base?: string; left?: RoomLeft | null; carry?: boolean }): void;
};

/** Hand the note's body to a room. Null when the editor does not show the note, a room already holds it, or typed words are still
 *  to be sent: the room's text does not have them, and would replace them on the screen (the caller asks again once they are sent). */
export function holdNoteForRoom(nodeId: string): RoomHold | null {
  if (!shows(nodeId) || holds.has(nodeId) || roomSeam.unsentTyping(nodeId)) return null;
  signedOut = false;
  const mine: RoomHeld = { nodeId, status: "saved", made: true, text: readOverviewDraft(nodeId)?.markdown ?? "" };
  holds.set(nodeId, mine);
  roomSeam.handOver(nodeId);
  return {
    handoff(left) {
      mine.leaving = mine.text;
      // (the session read `left` from the editor, which may be a keystroke ahead of or behind the draft)
      mine.left = typedSince(left, mine.text);
      mine.edit = undefined;
      // written now: the session no longer answers for what a pending write would have taken
      clearTimeout(mine.record?.timer);
      if (mine.record) mine.record.timer = undefined;
      keepRecord(mine, mine.left);
    },
    onEdit(edit) { mine.edit = edit; },
    status(status) {
      if (holds.get(nodeId) !== mine) return;
      mine.status = status;
      roomSeam.refresh(nodeId);
    },
    onSettle(settle) { if (holds.get(nodeId) === mine) mine.settle = settle; },
    keep(take) {
      if (holds.get(nodeId) !== mine) return;
      if (take) scheduleRecord(mine, take);
      else dropRecord(mine);
    },
    keepNow() { writeNow(mine, true); },
    release({ stored, base: known, left, carry }) {
      if (holds.get(nodeId) !== mine) return;
      if (!stored && left) {
        mine.edit = undefined;
        mine.leaving = undefined;
        mine.status = "unsaved";
        // (after a handoff, `mine.left` also has what was typed since)
        mine.left ??= left;
        mine.carry = !!carry && !!mine.left.typing && keepsRoomTyping();
        mine.settling = mine.carry || asTyping(mine.left) ? toRecord(mine) : giveBack(mine);
        roomSeam.refresh(nodeId);
        return;
      }
      dropRecord(mine);
      holds.delete(nodeId);
      const row = getNode(nodeId);
      const storedBody = row && !nodeNeedsBody(row) ? row.markdown ?? "" : null;
      // Only the text frozen on departure belongs to this acknowledgement. A reopened draft may already be newer.
      const base = stored ? mine.leaving ?? mine.text : known ?? storedBody;
      if (base === null) { roomSeam.takeOver(nodeId, mine.text, false); return; }
      // (what this page shows and the room stored can differ by others' words still on their way here)
      handToOrdinarySaving(nodeId, mine.text, base, false);
    },
  };
}

/** Hands what this page's left room never confirmed to the typing record, which sends it and takes what is typed from here on.
 *  True once the device or the server has it. A device that takes no record is brought to the server by the room's list instead. */
async function toRecord(mine: RoomHeld): Promise<boolean> {
  await betweenCompositions(mine.nodeId);
  if (holds.get(mine.nodeId) !== mine) return false;
  clearTimeout(mine.record?.timer);
  const left = mine.left = typedSince(mine.left!, mine.text);
  if (mine.record && !mine.record.tail) dropRecord(mine);
  const record = mine.record ??= { key: left.clientId };
  record.timer = undefined;
  record.tail ??= roomTypingTail(mine.nodeId);
  const typing = typingOf(left, mine.carry);
  const letGo = record.tail.leave(typing);
  if (!letGo) {
    dropRecord(mine);
    mine.left = { ...left, typing: undefined };
    return giveBack(mine);
  }
  mine.record = undefined;
  mine.recorded = true;
  holds.delete(mine.nodeId);
  return roomSeam.recorded(mine.nodeId, typing.writer, left.text, left.typing!.base, letGo);
}

/** Brings what this page's left room never confirmed to the server, by its list, and hands the note back to ordinary
 *  saving. True when over. */
async function giveBack(mine: RoomHeld): Promise<boolean> {
  for (let tries = 0; ; ) {
    // Asked only between compositions, so this page does not hand the room a half-typed word. The records written while
    // composing do put it in the list (listed()): it stays an entry, and what is chosen follows as another. A page that
    // takes such a record up, this one being gone, brings the text as far as it was typed.
    await betweenCompositions(mine.nodeId);
    // (a page that let go of the note, signing out or a test's reset, writes no record any more)
    if (holds.get(mine.nodeId) !== mine) return false;
    clearTimeout(mine.record?.timer);
    if (mine.record) mine.record.timer = undefined;
    mine.left = typedSince(mine.left!, mine.text);
    const asked = listed(mine);
    keepRecord(mine, asked);
    const verdict = await askAboutLeft(asked, server(), true, tries);
    if (holds.get(mine.nodeId) !== mine) return false;
    if (verdict.kind === "wait") { held(mine); await retryLater(tries++); continue; }
    // a composition began while asking: the answer waits for its end, and is asked for again
    if (roomSeam.composing(mine.nodeId)) continue;
    // typed while asking: more of the list, so it goes the same way
    if (verdict.kind === "stored" && mine.text !== asked.end) { tries = 0; continue; }
    try { await finish(mine, verdict); }
    catch (error) { console.warn("[collab] the text kept from a left room could not be handed over", error); return false; }
    return true;
  }
}

/** A device's page whose room cannot be reached says so: the words are kept here, and are not in this device's note. */
function held(mine: RoomHeld): void {
  if (!mine.left?.ownCopy || mine.status === "held") return;
  mine.status = "held";
  roomSeam.refresh(mine.nodeId);
}

/** Kept as a refused save is: in the recovery panel, to be read and copied. The note keeps the server's text. */
async function keepForPerson(nodeId: string, text: string): Promise<void> {
  await keepWordsAndTell(
    [{ method: "PATCH", path: `/api/nodes/${encodeURIComponent(nodeId)}`, body: JSON.stringify({ markdown: text }), idemKey: randomUUID() }],
    { reason: t("The shared note changed while you were away, so your version was not written over it."), shared: true },
  );
}

async function finish(mine: RoomHeld, verdict: Exclude<LeaveVerdict, { kind: "wait" }>): Promise<void> {
  const { nodeId } = mine;
  // keeping takes a while: what is typed or composed meanwhile is part of the version to keep
  if (verdict.kind === "keep") {
    for (let kept: string | undefined; kept !== mine.text || roomSeam.composing(nodeId); ) {
      await betweenCompositions(nodeId);
      if (kept !== mine.text) await keepForPerson(nodeId, kept = mine.text);
    }
  }
  if (verdict.kind === "save") return saveOrdinarily(mine, mine.text, verdict.base, verdict.read);
  dropRecord(mine);
  holds.delete(nodeId);
  if (shows(nodeId)) roomSeam.adopt(nodeId, verdict.current, verdict.read);
}

/** A record another page made: its list goes to the room as it is. What cannot be placed, and words that page typed outside
 *  the list, are kept for the person. The record then leaves the device. Returns the note as it reads
 *  (`read`: LeaveVerdict's). */
async function handOver(key: string, found: RoomLeft, waiting: () => void): Promise<{ current: string; read: boolean }> {
  for (let tries = 0; ; ) {
    // (read again before each try: the page that writes it may have added to it while this one waited)
    const now = leftRecords.entries().find(([at]) => at === key)?.[1];
    // (a device's page that saved it itself dropped it: handing it over now would put the words in twice)
    if (!now && found.ownCopy) return server().current(found.noteId).then((current) => ({ current, read: true }), () => ({ current: found.text, read: false }));
    found = now ?? found;
    const verdict = await askAboutLeft(found, server(), false, tries);
    if (verdict.kind === "wait") { waiting(); await retryLater(tries++); continue; }
    // (only the maker is ever told to save)
    const current = verdict.kind === "save" ? found.base : verdict.current;
    if (verdict.kind !== "stored" || (found.text !== found.end && found.text !== current)) await keepForPerson(found.noteId, found.text);
    leftRecords.drop(key, found);
    return { current, read: verdict.read };
  }
}

/** Lets a hold go with `text` still to be saved. Ordinary saving has it on this device only a while later, so the record stays until
 *  it does: a page killed first leaves the words to the next one, which keeps them for the person. Where the server refuses them and
 *  recovery has them, the record goes too, so that no later page keeps them a second time. */
function saveOrdinarily(mine: RoomHeld, text: string, base: string, read: boolean): void {
  const { nodeId } = mine;
  const record = keepForSaving(mine, text, base);
  // (not for this page to take up while it is saving it)
  if (record) bringing.add(record.key);
  holds.delete(nodeId);
  handToOrdinarySaving(nodeId, text, base, read);
  if (record) void settleNoteSaves(nodeId).then((saved) => {
    if (saved || recoveryHolding(nodeId, { markdown: text })) record.drop();
  }).finally(() => bringing.delete(record.key));
}

/** The note's text goes back to ordinary saving, merged onto `base` (`read`: LeaveVerdict's). */
function handToOrdinarySaving(nodeId: string, text: string, base: string, read: boolean): void {
  if (!shows(nodeId)) {
    // The editor moved on first: the text the room left is this note's own save, from that base.
    if (text !== base) void saveNoteBody(nodeId, text, base).catch(() => {});
    return;
  }
  roomSeam.bases.set(nodeId, { markdown: base, title: roomSeam.bases.get(nodeId)?.title ?? getNode(nodeId)?.title ?? "" });
  // The room no longer holds it: the text goes back to ordinary saving like a keystroke.
  const shown = readOverviewDraft(nodeId)?.markdown ?? "";
  roomSeam.takeOver(nodeId, base, read);
  if (shown !== base) typeIntoDraft(nodeId, { markdown: shown });
  else roomSeam.refresh(nodeId);
}

/** Records this page is handing over now. */
const bringing = new Set<string>();

/** Hands over every record on this device that this page does not write itself, whoever made it and whether or not that
 *  page is still there (roomLeave.ts says why that is safe). Resolves once `nodeId` (if it has one, or is being brought to
 *  the server by this page) is free for a room again. */
export async function resumeLeftRooms(nodeId?: string): Promise<void> {
  const writing = new Set([...holds.values()].map((held) => held.record?.key));
  const byNote = new Map<string, [string, RoomLeft][]>();
  const found = leftRecords.entries().filter(([key]) => !writing.has(key) && !bringing.has(key)).sort(([, a], [, b]) => (a.at ?? 0) - (b.at ?? 0));
  for (const entry of found) byNote.set(entry[1].noteId, [...byNote.get(entry[1].noteId) ?? [], entry]);
  for (const [noteId, all] of byNote) {
    for (const [key] of all) bringing.add(key);
    // A record with no words of this person's is no text of theirs to go on from: what they typed on it would be in no list, and could
    // only be kept for them. The note stays as this page has it, and the sync brings what the record gives the server.
    const others = all.filter(([, left]) => !left.own);
    if (others.length) void takeUp(others, null);
    const records = all.filter(([, left]) => left.own);
    if (!records.length) continue;
    // showing a record's text replaces the draft's, so it waits like any outside text (and only then, so that a second
    // call still finds the hold at once)
    if (roomSeam.composing(noteId)) await betweenCompositions(noteId);
    // a note this page holds already shows its own text: the others are only handed over
    if (holds.has(noteId)) { void takeUp(records, null).catch(() => {}); continue; }
    // Typed into this note before its records were taken up: that typing was made on the note as this page loaded it, so it
    // is saved now, on that base, before the note shows a record's text (adopted later, a base the typing was never made on
    // would have it delete what the record brings).
    const early = roomSeam.sendNow(noteId);
    // (the page's own record of typing is on that older text too: it ends here, and a new one starts on the text the note has
    // once the records are handed over)
    roomSeam.handOver(noteId);
    // the one written last is what the person saw last: shown, and typed on, until all of them are handed over
    const [, last] = records.at(-1)!;
    const mine: RoomHeld = { nodeId: noteId, status: "unsaved", made: false, text: last.text, shown: last.text, left: last };
    holds.set(noteId, mine);
    roomSeam.show(noteId, last.text);
    mine.settling = takeUp(records, mine, early);
  }
  if (nodeId) await holds.get(nodeId)?.settling;
}

async function takeUp(records: [string, RoomLeft][], mine: RoomHeld | null, early?: Promise<unknown>): Promise<boolean> {
  try {
    // the note is read below and put on the page: read before that save has landed, the page would fall behind the base the
    // save leaves, and its next save would delete the words just sent
    await early?.catch(() => {});
    let note: { current: string; read: boolean } | null = null;
    for (const [key, left] of records) note = await handOver(key, left, () => { if (mine && holds.get(mine.nodeId) === mine) held(mine); });
    // (a page that let go of the note meanwhile has nothing more to do with it)
    if (!mine) return true;
    await betweenCompositions(mine.nodeId);
    if (holds.get(mine.nodeId) !== mine) return true;
    const { nodeId, text, shown, typed } = mine;
    const { current, read } = note!;
    // What was typed here is this page's own: its changes, moved onto the note as it reads, saved onto that. Never onto the
    // shown text: it may have words the note does not, typed by another page, and a merge could carry them in.
    if (typed && text !== shown) {
      const moved = typed.map(ChangeSet.of(changedSpan(shown!, current), shown!.length)).apply(Text.of(current.split("\n"))).toString();
      if (shows(nodeId)) roomSeam.show(nodeId, moved);
      saveOrdinarily(mine, moved, current, read);
      return true;
    }
    dropRecord(mine);
    holds.delete(nodeId);
    if (shows(nodeId)) roomSeam.adopt(nodeId, current, read);
    return true;
  } catch (error) {
    console.warn("[collab] the text kept from a left room could not be handed over", error);
    return false;
  } finally {
    for (const [key] of records) bringing.delete(key);
  }
}

// The holds live as long as the page (a room ends them); a test starts with none.
registerModuleState({ name: "draftRoomHold", scope: "page", clear: () => { holds.clear(); bringing.clear(); signedOut = false; } });
