// This device's record of what was typed into a note with no live-editing room (or not stored by one this page lost: `roomTypingTail`),
// and how far each part of it got
// (docs/architecture/proposals/offline-typing-one-record-2026-12-28.md §2, §3). The one owner of: what is on the device, when an
// editor takes a new writer, which writers a delivery follows, and what is dropped once the server has it. An open editor reaches it
// through draftTyping.ts; typingSender.ts sends it.
//
//   const typing = await openTyping(noteId, { text: serverText, day });   // typing.text: what to show (words not sent yet are in it)
//   typing.record(changes);                                              // every edit of the editor's, from typing.text
//   const send = await typing.toSend();                                  // the save to make now, or null
//   const swap = typing.taken(send, { markdown, typing_taken, day });    // the server answered: a string is the text to show now
//
// The rules it keeps:
//  - Only the editor that made a writer adds edits to it. A record is one writer's. Its page delivers it while it is there; once it
//    is gone any page does. Delivering one twice adds nothing.
//  - A record made on top of an earlier page's lists that writer in `after`, and is offered only once the earlier one is gone from
//    here (taken). A page builds only on a writer whose page is gone (its Web Lock is free): building on a live one would end it.
//  - Settled edits are on IndexedDB. What a leaving page had not written there yet is kept in localStorage (the "tail"), and the
//    next page records it under a writer of its own. Without Web Locks no page can tell another is gone: records are delivered
//    as they are, and a tail is only handed out as lost words, for the person.
//  - A write the device refuses is tried again by itself; a record another took over from stays until that one is written.
//  - A record is dropped only when the server has all of it, or its words were given to the person.
//  - A page frozen in the back/forward cache is gone (webLock.ts endTabLocks): it lets go of its lock once its tail is kept, and does nothing on
//    the device after that. Its transactions are ended too: WebKit keeps a frozen page's open, and the next page waits on them.
//  - Losing the workspace (forgetTyping) ends all of it: nothing of its notes stays on the device, and an editor still open here
//    neither writes its words back nor offers them for sending. The page stays closed to the workspace until it is loaded again.

import { ChangeSet, Text } from "@codemirror/state";
import { TYPING_AFTER_MAX } from "@onden/markdown/contract";
import { editsOfChanges, liveEditOf, type EditOp, type LiveEdit, type ReplicaSnapshot } from "@onden/markdown/replay";
import { getAccountStorageScope } from "../accountStorage";
import { changedSpan } from "../changedSpan";
import { keyedPref, keyedPrefIds } from "../keyedPrefs";
import { registerModuleState } from "../moduleState";
import { onPageHide } from "../pageHide";
import { createSaveDebounce, draftKeepDelayMs, SAVE_DEBOUNCE_MS } from "../persistScheduler";
import { getPrefJson, PREFS, removePref, setPrefJson } from "../prefs";
import { randomUUID } from "../uuid";
import { canHoldTabLock, heldLockNames, holdLockUntilReleased, onTabLocksEnded, tabLocksEnded, withTabLock } from "../webLock";
import { typedBehind, type Behind } from "./typedBehind";
import { lines, RECORDS_TYPING } from "./typingDue";

type Slot = ReplicaSnapshot & {
  noteId: string;
  writer: string;
  /** The editor that may still add to it, by the Web Lock it holds while it is there ("": none). */
  page: string;
  /** The day each writer in the record was made, as this device last heard it from the server. */
  born: Record<string, string>;
  /** The writers it was built on, oldest first. */
  after: string[];
  /** The text the record draws. */
  screen: string;
  /** Which state of this writer's record it is: the last edit grows under its number until it settles. */
  rev: number;
  at: number;
  /** Set where the record came out of a live-editing room: that making of the room, and the version the editor had taken in. A record
   *  built on it has no room of its own. */
  room?: { epoch: string; version: number };
  /** Its words, or those it was built on, were typed into a shared note's room: the person is told where they are kept instead. */
  shared?: true;
  /** The edits of others in it are saved with it, and marked as theirs (spine/typingMarks.ts). */
  carry?: boolean;
  /** How many edits its writer had made when it left its room: those the record does not hold are in `base`, and the next is numbered on. */
  numbered?: number;
  /** It left its room with nothing of this person's own unstored: until they type, what it brings is others' words only. */
  theirs?: boolean;
};
/** Words that will not go into the note by themselves: `text` as it was on screen, typed on `base`. */
type LostTyping = { writer: string; base: string; text: string };
/** `text` only without Web Locks, where no page takes a tail in and another may have dropped its record: it has to say it all itself. */
type Tail = {
  noteId: string;
  page: string;
  /** The writer it is being recorded under, decided before the record is written: doing it again writes the same record. */
  next?: string;
  /** What to add to the record, by the state of it that is found. */
  from: { rev: number; ops: EditOp[] }[];
  text?: string;
  /** The whole record, only where the page left before it was ever written. */
  record?: Slot;
  /** Set where the editor's record was not open yet, so that `record` says only what was typed on which text, and not which earlier
   *  record that text came from. Of one page's editors the later has the higher number. */
  early?: number;
};

/** One delivery: `markdown` and `typing` of a save (PATCH /api/nodes/:id). */
export type TypingSend = {
  writer: string;
  markdown: string;
  shared?: true | undefined;
  typing: { writer: string; record: ReplicaSnapshot & { born: Record<string, string> }; after: string[]; room?: { epoch: string; version: number }; carry?: boolean };
};

const LOCK = "onden-typing-page:";
const tailOf = (writer: string) => keyedPref(PREFS.typingTail, writer);
/** This page forgot the workspace's typing: it keeps none from here on. */
let forgotten = false;
/** How many editors this page has opened a record for (`Tail.early`). */
let opened = 0;
const putTail = (writer: string, tail: Tail): boolean => !forgotten && setPrefJson(tailOf(writer), tail);
const textOf = (value: string) => Text.of(value.split("\n"));
/** The number of the last edit `writer` itself has in the record (0: none). */
const made = (slot: { writer: string; edits: readonly LiveEdit[] }): number => {
  const own = slot.edits.filter((e) => e.id.startsWith(`${slot.writer}:`)).at(-1);
  return own ? Number(own.id.slice(slot.writer.length + 1)) : 0;
};
/** Nothing in it is this person's to lose: refused, it is dropped without a card. */
const wordless = (slot: Slot): boolean => !!slot.theirs && made(slot) <= (slot.numbered ?? 0);
/** Whether it brings the note something by itself: typing of its own, or others' words a lost room may never have stored. */
const brings = (slot: Slot): boolean => made(slot) > 0 || (!!slot.theirs && slot.screen !== slot.base);
/** Whether a record is still to be delivered: it brings something, or a later one was built on it (the server takes that one
 *  only once it has marked this writer, with nothing of its own too). */
const needed = (slot: Slot, all: readonly Slot[]): boolean => brings(slot) || all.some((o) => made(o) > 0 && o.after.includes(slot.writer));
/** What the next edit is made on. One line of edits: the last one. A record out of a room may hold edits made beside each other. */
const headsOf = (slot: Slot): string[] => {
  const heads = new Set(slot.heads);
  for (const edit of slot.edits) { for (const parent of edit.parents) heads.delete(parent); heads.add(edit.id); }
  return [...heads];
};
const applied = (text: string, ops: readonly EditOp[]): string =>
  ops.reduceRight((out, [at, gone, insert]) => out.slice(0, at) + insert + out.slice(at + gone), text);

/** `changes` as the editor counts them, on `text` as it is kept: an editor reads "\r\n" as one line break, so every position past one
 *  is one short per pair before it. What is kept stays byte for byte the server's text, which is how it knows the record's base. */
function onKeptText(changes: ChangeSet, text: string): ChangeSet {
  if (!text.includes("\r\n")) return changes;
  /** Where each pair's line break is, in the editor's count. */
  const pairs = [...text.matchAll(/\r\n/g)].map((m, before) => m.index - before);
  const kept = (at: number) => {
    let low = 0;
    for (let high = pairs.length; low < high;) {
      const mid = (low + high) >> 1;
      if (pairs[mid]! < at) low = mid + 1;
      else high = mid;
    }
    return at + low;
  };
  const specs: { from: number; to: number; insert: Text }[] = [];
  changes.iterChanges((from, to, _from, _to, insert) => { specs.push({ from: kept(from), to: kept(to), insert }); });
  return ChangeSet.of(specs, text.length);
}

// ── the records on IndexedDB, one per account and writer ────────────────────

/** This page's transactions under way. */
const running = new Set<IDBTransaction>();
/** The page is frozen from here on (its tail is kept, and says what each state of the record on the device lacks). */
function endTransactions(): void {
  for (const tx of running) try { tx.abort(); } catch { /* it has just ended by itself */ }
}

function disk<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, key: (writer: string) => IDBValidKey) => () => T): Promise<T> {
  const scope = getAccountStorageScope();
  // (never answered: the page is opened anew when it comes back)
  if (tabLocksEnded()) return new Promise(() => {});
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("onden-typing", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("records");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).then((db) => new Promise<T>((resolve, reject) => {
    if (tabLocksEnded()) { db.close(); return; }
    const tx = db.transaction("records", mode);
    running.add(tx);
    const result = run(tx.objectStore("records"), (writer) => [scope, writer]);
    tx.oncomplete = () => { running.delete(tx); db.close(); resolve(result()); };
    tx.onabort = () => { running.delete(tx); db.close(); reject(tx.error ?? new DOMException("typing record transaction aborted", "AbortError")); };
  }));
}

/** This account's records. */
const allSlots = (): Promise<Slot[]> => disk("readonly", (store) => {
  const scope = getAccountStorageScope();
  const found: Slot[] = [];
  store.openCursor().onsuccess = function (this: IDBRequest<IDBCursorWithValue | null>) {
    const cursor = this.result;
    if (!cursor) return;
    if ((cursor.key as string[])[0] === scope) found.push(cursor.value as Slot);
    cursor.continue();
  };
  return () => found;
});
const slotsOf = async (noteId: string): Promise<Slot[]> => (await allSlots()).filter((s) => s.noteId === noteId);
const put = (slot: Slot) => disk("readwrite", (store, key) => { if (!forgotten) store.put(slot, key(slot.writer)); return () => {}; });
/** Drops `writer`'s record. With `upTo`, only where it has nothing past that edit, on disk or in a tail (its page writes on). */
const drop = (writer: string, upTo?: number) => disk("readwrite", (store, key) => {
  const read = store.get(key(writer));
  read.onsuccess = () => {
    const slot = read.result as Slot | undefined;
    if (slot && (upTo === undefined || (made(slot) <= upTo && (!canHoldTabLock() || getPrefJson(tailOf(writer)) === null)))) store.delete(key(writer));
  };
  return () => {};
});

/** Access to the workspace ended: every record and tail this account has here goes, and this page keeps no more (see the rules above). */
export async function forgetTyping(): Promise<void> {
  forgotten = true;
  for (const writer of keyedPrefIds(PREFS.typingTail)) removePref(tailOf(writer));
  const scope = getAccountStorageScope();
  // (every [scope, writer] key: an array sorts after any string)
  await disk("readwrite", (store) => { store.delete(IDBKeyRange.bound([scope], [scope, []])); return () => {}; });
}
registerModuleState({ name: "typingRecord", scope: "page", clear: () => { forgotten = false; running.clear(); } });

// ── what pages that are gone left ───────────────────────────────────────────

/** The note's records and which editors are gone. An editor takes its lock before it writes anything, so it is looked for first,
 *  then asked about, then the records are read again: one that is gone then writes no more, and one that came meanwhile is left
 *  alone. Without Web Locks none is known to be gone. */
async function goneRecords(noteId: string): Promise<{ slots: Slot[]; isGone: (of: { page: string }) => boolean }> {
  if (!canHoldTabLock()) return { slots: await slotsOf(noteId), isGone: () => false };
  const tails = keyedPrefIds(PREFS.typingTail).flatMap((writer) => (getPrefJson(tailOf(writer)) as Tail | null)?.page ?? []);
  const seen = new Set([...(await slotsOf(noteId)).map((s) => s.page), ...tails]);
  const held = await heldLockNames(LOCK);
  return { slots: await slotsOf(noteId), isGone: ({ page }) => page === "" || (seen.has(page) && !held.has(LOCK + page)) };
}

/** `isGone`'s newest record with typing that no other was built on. An older one beside it is delivered on its own. */
function newestLeft(slots: readonly Slot[], isGone: (of: { page: string }) => boolean, drawing?: string): Slot | undefined {
  const left = slots.filter((s) => isGone(s) && made(s) > 0);
  const ends = left.filter((s) => !left.some((o) => o.after.includes(s.writer))).sort((a, b) => b.at - a.at);
  return ends.find((s) => lines(s.screen) === drawing) ?? ends[0];
}
/** `slot`, with nothing typed in it yet, as one built on `last`. */
const builtOn = (slot: Slot, last: Slot): Slot =>
  ({ ...slot, base: last.base, heads: last.heads, edits: last.edits, born: { ...last.born, ...slot.born }, after: [...last.after, last.writer], screen: last.screen, ...(last.shared ? { shared: true } : {}), ...(last.carry ? { carry: true } : {}) });

/** The record of an editor whose page left before it was open, as opening it would have made it: on what earlier editors left
 *  unsent, which the text it was typed on may already have shown. On its own the server would refuse it: that text was never there.
 *  Null where nothing of it is left to add. */
function openedLate(early: Slot, slots: readonly Slot[], isGone: (of: { page: string }) => boolean): Slot | null {
  const last = newestLeft(slots, isGone, lines(early.base));
  if (!last) return early;
  const { edit } = typedBehind(null, lines(early.base), lines(early.screen), lines(last.screen));
  if (edit.empty) return null;
  const on = textOf(last.screen);
  const changes = onKeptText(edit, last.screen);
  const slot = builtOn(early, last);
  return { ...slot, edits: [...slot.edits, liveEditOf(early.writer, 1, headsOf(slot), changes, on)], screen: changes.apply(on).toString() };
}

/** What a tail adds to its record: null where the record has moved on since (it holds those words). */
function tailText(slot: Slot, tail: Tail): string | null {
  const from = tail.from.find((t) => t.rev === slot.rev);
  return from ? applied(slot.screen, from.ops) : null;
}

/** Turns the tail of every gone page into a record of its own, and forgets records with nothing to deliver. One page at a time: two doing it
 *  would record the same words under two writers. `resume`: a tail this page itself hands on (`roomTypingTail`), taken in although
 *  it is still held, as `resume.page`'s record. */
function takeInTails(noteId: string, resume?: { writer: string; page: string }): Promise<void> {
  return withTabLock("onden-typing-tails", async () => {
    const { slots, isGone } = await goneRecords(noteId);
    const record = async (slot: Slot) => { await put(slot); slots.push(slot); };
    const tails = keyedPrefIds(PREFS.typingTail).flatMap((writer) => {
      const tail = getPrefJson(tailOf(writer)) as Tail | null;
      return tail?.noteId === noteId && (writer === resume?.writer || isGone(tail)) ? [{ writer, tail }] : [];
    });
    // (an editor that was still opening comes after those its text came from)
    for (const { writer, tail } of tails.sort((a, b) => (a.tail.early ?? 0) - (b.tail.early ?? 0))) {
      let slot = slots.find((s) => s.writer === writer);
      if (!slot && tail.record) {
        slot = (tail.early ? openedLate(tail.record, slots, isGone) : tail.record) ?? undefined;
        if (slot) await record(writer === resume?.writer ? { ...slot, page: resume.page } : slot);
      }
      const screen = slot ? tailText(slot, tail) : null;
      if (slot && screen !== null && screen !== slot.screen) {
        const next = tail.next ?? randomUUID();
        putTail(writer, { ...tail, next });
        const edit = liveEditOf(next, 1, headsOf(slot), ChangeSet.of(changedSpan(slot.screen, screen), slot.screen.length), textOf(slot.screen));
        await record({ ...slot, writer: next, numbered: 0, page: "", edits: [...slot.edits, edit], born: { ...slot.born, [next]: slot.born[writer]! }, after: [...slot.after, writer], screen, rev: 0, at: Date.now() });
      }
      removePref(tailOf(writer));
    }
    const { slots: now, isGone: stillGone } = await goneRecords(noteId);
    for (const slot of now) if (stillGone(slot) && !needed(slot, now) && getPrefJson(tailOf(slot.writer)) === null) await drop(slot.writer);
  });
}

/** The notes with typing on this device that the server has not said it has: for sending it without the note being opened. */
export async function unsentTypingNotes(): Promise<string[]> {
  const all = await allSlots();
  const tails = keyedPrefIds(PREFS.typingTail).flatMap((writer) => (getPrefJson(tailOf(writer)) as Tail | null)?.noteId ?? []);
  return [...new Set([...all.filter((s) => needed(s, all)).map((s) => s.noteId), ...tails])];
}

/** For each note with typing no page here is editing: the text the newest such record draws. */
export async function unsentScreens(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const noteId of await unsentTypingNotes()) {
    await takeInTails(noteId);
    const { slots, isGone } = await goneRecords(noteId);
    const last = slots.filter((s) => isGone(s) && needed(s, slots) && !slots.some((o) => o.after.includes(s.writer))).sort((a, b) => b.at - a.at)[0];
    if (last) found.set(noteId, last.screen);
  }
  return found;
}

// ── one editor's typing ─────────────────────────────────────────────────────

export type TypingSession = Awaited<ReturnType<typeof openTyping>>;

/** Starts this editor's record of `noteId`, whose text on the server is `text`, heard on `day`. `resume`: the writer of a record this
 *  page itself left (a room's editor, `roomTypingTail`): it goes on under that writer, so that all of it can go back to its room. */
export async function openTyping(noteId: string, { text, day, resume }: { text: string; day: string; resume?: string | undefined }) {
  const page = randomUUID();
  const fresh = (base: string): Slot => {
    const writer = randomUUID();
    return { noteId, writer, page, base, heads: [], edits: [], born: { [writer]: day }, after: [], screen: base, rev: 0, at: Date.now() };
  };
  let slot = fresh(text);
  const release = await holdLockUntilReleased(LOCK + page);
  try {
    await takeInTails(noteId, resume === undefined ? undefined : { writer: resume, page });
    const { slots, isGone } = await goneRecords(noteId);
    const own = slots.find((s) => s.writer === resume);
    const last = newestLeft(slots, isGone);
    if (own) slot = { ...own, page };
    else if (last) slot = builtOn(slot, last);
  } catch { /* the device cannot be read: this editor starts on the server's text */ }

  /** What is typed and not settled into an edit yet, on `slot.screen`. */
  let pending: ChangeSet | null = null;
  let doc = textOf(slot.screen);
  /** Set while the editor goes on typing on a text behind this one (`typed`). */
  let behind: Behind | null = null;
  /** The record with what is not settled yet as its last edit: what goes to the device. No page sends it before it settles (one
   *  that takes it up from the device does so once this page is gone, and then it grows no more). */
  const whole = (): Slot => {
    const edit = pending && liveEditOf(slot.writer, Math.max(made(slot), slot.numbered ?? 0) + 1, headsOf(slot), pending, textOf(slot.screen));
    return edit?.ops.length ? { ...slot, edits: [...slot.edits, edit], screen: doc.toString() } : slot;
  };
  let onDisk: Slot | null = null;
  const isOnDisk = () => onDisk?.writer === slot.writer && onDisk.rev === slot.rev;
  let writing: Slot | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const later = (step: () => Promise<unknown>) => { queue = queue.then(step).catch(() => {}); };
  const retried = new Set<string>();
  /** Writers this editor has moved on from: their records go once the one that took over is on the device. */
  const replaced: string[] = [];
  /** Every earlier record this one was built on is gone from the device (another page delivered or gave it up): their words are
   *  the server's now, and with nothing typed here there is nothing to send. Found by `toSend`, which reads the device. */
  let earlierGone = false;
  /** Looks at what `records` read of the device (null: it could not be read, which says nothing about what is still there). */
  const lookForEarlier = (onDevice: Slot[] | null) => {
    if (onDevice && !pending && made(slot) === 0 && slot.after.length > 0) earlierGone = !onDevice.some((s) => slot.after.includes(s.writer));
  };
  const again = createSaveDebounce(SAVE_DEBOUNCE_MS.overview);
  let closed = false;
  const debounce = createSaveDebounce(SAVE_DEBOUNCE_MS.overview);

  const save = () => later(async () => {
    if (isOnDisk()) return;
    const next = writing = whole();
    try { await put(next); onDisk = next; }
    catch (error) {
      // the words must not stay in memory alone: written again by itself
      if (!closed) again.run(save);
      throw error;
    } finally { writing = null; }
    for (const old of replaced.splice(0)) { await drop(old); removePref(tailOf(old)); }
    if (isOnDisk()) removePref(tailOf(next.writer));
  });
  save();

  const settle = () => {
    debounce.cancel();
    if (!pending) return;
    // (typed and taken back: an edit of nothing is one the server does not take, and `whole` has none)
    slot = whole();
    pending = null;
    save();
  };

  let soon: ReturnType<typeof setTimeout> | null = null;
  /** As soon after a key as the draft's own saves keep theirs (draftJournal.ts): a browser that is ended sends no event. */
  const keepSoon = () => {
    soon ??= setTimeout(() => {
      soon = null;
      // (without Web Locks any page may send what it finds, so nothing there may grow)
      if (canHoldTabLock()) save(); else settle();
    }, draftKeepDelayMs(slot.base.length + doc.length));
  };

  /** The page was frozen: the next one has the words from here on, and this one keeps nothing more. */
  let left = false;
  /** The page is going: what the disk may not have, at once. Against both what is written and what is being written. */
  const keepTail = () => {
    if (left) return;
    const screen = doc.toString();
    const from = [onDisk, writing].flatMap((s) => (s && s.writer === slot.writer && s.screen !== screen
      ? [{ rev: s.rev, ops: editsOfChanges([changedSpan(s.screen, screen)], textOf(s.screen)) }] : []));
    const unwritten = onDisk?.writer !== slot.writer;
    // (nothing to keep: all of it is on the device, or nothing was typed. A tail kept earlier says words since taken back)
    if (!from.length && !(unwritten && whole().edits.length > 0)) { removePref(tailOf(slot.writer)); return; }
    putTail(slot.writer, {
      noteId,
      page,
      from,
      ...(unwritten ? { record: whole() } : {}),
      ...(canHoldTabLock() ? {} : { text: screen }),
    });
  };
  const leave = () => {
    keepTail();
    if (!tabLocksEnded()) { settle(); return; }
    left = true;
    endTransactions();
    release();
  };
  const unhook = onPageHide(leave);

  /** A new writer on `base`, showing `screen`; the old one's record goes once the new one is written. */
  const renew = (base: string, screen: string) => {
    const old = slot.writer;
    debounce.cancel();
    pending = null;
    slot = fresh(base);
    earlierGone = false;
    const next = slot.writer;
    if (screen !== base) {
      const edit = liveEditOf(next, 1, [], ChangeSet.of(changedSpan(base, screen), base.length), textOf(base));
      slot = { ...slot, edits: [edit], screen };
    }
    doc = textOf(screen);
    onDisk = null;
    replaced.push(old);
    save();
  };

  /** The records this editor may deliver or give up: its own, as it is in memory, and those of pages that are gone (a tail taken in
   *  first). A page that is still there delivers its own: dropping it from here would take the ground from under its next tail. */
  const records = async (): Promise<{ all: Slot[]; onDevice: Slot[] | null }> => {
    if (forgotten) return { all: [], onDevice: null };
    await takeInTails(noteId).catch(() => {});
    const read = await goneRecords(noteId).catch(() => null);
    // (without Web Locks no page is known to be there: any record may be delivered, as it is)
    const isGone = !read ? () => false : canHoldTabLock() ? read.isGone : () => true;
    const all = [...(read?.slots ?? []).filter((s) => s.writer !== slot.writer), slot];
    return { all: all.filter((s) => (s === slot || isGone(s)) && needed(s, all)), onDevice: read?.slots ?? null };
  };

  return {
    /** The text the editor shows. */
    get text(): string { return doc.toString(); },
    /** Whether any of it is still to be taken by the server (its own edits, or the words of an earlier page it was made on). */
    get unsent(): boolean { return !!pending || brings(slot) || (slot.after.length > 0 && slot.screen !== slot.base && !earlierGone); },
    /** `unsent` as the device has it now: another page may have delivered the earlier page's words this one was built on. */
    async unsentNow(): Promise<boolean> {
      await this.written();
      lookForEarlier((await records()).onDevice);
      return this.unsent;
    },
    /** Whether all of it is on the device (false: say so, and ask before leaving). */
    get onDevice(): boolean { return isOnDisk(); },

    /** One change of the editor's to `text`. */
    record(edit: ChangeSet): void {
      if (edit.empty) return;
      const changes = onKeptText(edit, doc.toString());
      pending = pending ? pending.compose(changes) : changes;
      doc = changes.apply(doc);
      slot = { ...slot, rev: slot.rev + 1 };
      debounce.run(settle);
      // (all of it taken back: at once, or a page ended now would bring it again)
      if (doc.length === slot.base.length && doc.toString() === slot.base) save(); else keepSoon();
    },

    /** The editor's text went from `before` to `after` (both as it counts line breaks). Where the record holds something else
     *  by now (the server's merge, words an earlier page left), the change is moved onto that, so nothing of it is lost. */
    typed(before: string, after: string): void {
      const truth = lines(doc.toString());
      if (truth === before) { behind = null; this.record(ChangeSet.of(changedSpan(before, after), before.length)); return; }
      const moved = typedBehind(behind, before, after, truth);
      this.record(moved.edit);
      behind = moved.behind;
    },

    /** Resolves once what is settled so far has been tried on the device. */
    async written(): Promise<void> { settle(); if (!isOnDisk()) save(); await queue; },

    /** The next delivery: the oldest record here whose earlier ones are all taken. Sent after it is on the device (and where the
     *  device takes nothing, all the same). */
    async toSend(): Promise<TypingSend | null> {
      await this.written();
      const { all, onDevice } = await records();
      lookForEarlier(onDevice);
      const next = all.filter((s) => !s.after.some((w) => all.some((o) => o.writer === w))).sort((a, b) => a.at - b.at)[0];
      if (!next) return null;
      const { writer, base, heads, edits, born, after, screen, room, shared, carry } = next;
      // (every one listed is gone from here; the server marked the older of them followed as the later ones arrived)
      return { writer, markdown: screen, shared, typing: { writer, record: { base, heads, edits, born }, after: after.slice(-TYPING_AFTER_MAX), ...(room ? { room } : {}), ...(carry ? { carry } : {}) } };
    },

    /** Whether `send` was this editor's own words and more was typed since it was made. */
    grownSince(send: TypingSend): boolean { return send.writer === slot.writer && doc.toString() !== send.markdown; },

    /** The server took `send` and answered `markdown`. A string back: show it in place of `text` (a new writer starts on it). */
    taken(send: TypingSend, answer: { markdown: string; typing_taken?: { writer: string; n: number } | undefined; day: string }): string | null {
      day = answer.day;
      const n = answer.typing_taken?.writer === send.writer ? answer.typing_taken.n : null;
      if (send.writer !== slot.writer) {
        later(() => drop(send.writer, n ?? undefined));
        // the last of the earlier records is taken and nothing was typed here: the note as it is now can be shown
        if (send.writer !== slot.after.at(-1) || pending || made(slot) > 0) return null;
        renew(answer.markdown, answer.markdown);
        return answer.markdown;
      }
      const same = !pending && doc.toString() === send.markdown;
      if (n === null) {
        // not said how far (a whole save): all that was sent is there, what was typed since is a new writer's, on what was sent
        if (!same) { renew(send.markdown, doc.toString()); return null; }
      } else if (pending || made(slot) > n) return null;
      renew(answer.markdown, answer.markdown);
      return answer.markdown;
    },

    /** The server refused `send`. Null: send again (in the order `toSend` gives). Otherwise `lost` goes to the person, and once it
     *  is safe with them `discard(current)` drops it; it answers the text to show (`current`, where this editor's own words were
     *  among them), or false where more was typed meanwhile (ask `refused` again). */
    async refused(send: TypingSend, refusal: { code: "typing_unusable" | "typing_out_of_order"; waiting?: readonly string[] }) {
      settle();
      const { all } = await records();
      if (refusal.code === "typing_out_of_order") {
        const missing = (refusal.waiting ?? []).some((w) => !all.some((s) => s.writer === w));
        // one of them may have just been taken by another request: once more before giving up
        if (!missing || !retried.has(send.writer)) { if (missing) retried.add(send.writer); return null; }
      }
      // (this editor's own record counts even with nothing typed on it yet: it is built on the refused words)
      const chain = [...all.filter((s) => s !== slot), slot].filter((s) => s.writer === send.writer || s.after.includes(send.writer));
      const own = chain.some((s) => s.writer === slot.writer) ? doc.toString() : null;
      const empty = chain.some((s) => s.writer === send.writer && wordless(s));
      const lost: LostTyping[] = chain.filter((s) => !wordless(s) && !(empty && made(s) === 0)).map((s) => ({ writer: s.writer, base: s.base, text: s.writer === slot.writer ? own! : s.screen }));
      return {
        lost,
        discard: (current: string): string | null | false => {
          if (own !== null && (pending || doc.toString() !== own)) return false;
          for (const s of chain) if (s.writer !== slot.writer) later(() => drop(s.writer));
          if (own === null) return null;
          renew(current, current);
          return current;
        },
      };
    },

    /** The editor closes: what it typed stays on the device for a later page to deliver. The tail first: the page may be ended
     *  (or the device refuse the write) before the record is written. */
    async close(): Promise<void> {
      keepTail();
      await this.written();
      closed = true;
      again.cancel();
      if (soon) clearTimeout(soon);
      if (!brings(slot)) later(() => drop(slot.writer));
      await queue;
      unhook();
      release();
    },
  };
}

/** What a live-editing room's editor typed and the room has not said it stored, as a record (draftRoomHold.ts): `edits` are the
 *  room's since `base` and then this editor's own, and `screen` is what they draw. */
export type RoomTyping = ReplicaSnapshot & Pick<Slot, "writer" | "born" | "screen" | "room" | "carry" | "numbered" | "theirs">;

/** Whether a room's typing can be kept as a record here: without Web Locks a tail is only handed out as lost words. */
export const keepsRoomTyping = (): boolean => RECORDS_TYPING && canHoldTabLock() && !forgotten;

/** One room editor's record, kept on the device as the tail of a page that is there: `keep` replaces it (false: the device did not
 *  take it); `drop` when the room has stored it. `leave` writes it for the last time (false: not taken) and answers how to let go of
 *  it: until then no other page delivers it, so that an editor of this page can go on with it (`openTyping` `resume`). */
export function roomTypingTail(noteId: string): { keep(typing: RoomTyping): boolean; leave(typing: RoomTyping): (() => void) | false; drop(): void } {
  const page = randomUUID();
  const lock = holdLockUntilReleased(LOCK + page);
  let writer: string | undefined;
  const put = (typing: RoomTyping): boolean => {
    if (forgotten) return false;
    writer = typing.writer;
    const record: Slot = { ...typing, noteId, page, after: [], rev: 0, at: Date.now(), shared: true };
    return setPrefJson(tailOf(writer), { noteId, page, from: [], record } satisfies Tail);
  };
  const letGo = () => void lock.then((release) => release());
  // a frozen page is gone: its tail, kept as it typed, is the next page's to send (one still there would be waited for)
  const unhook = onTabLocksEnded(letGo);
  const end = () => { writer = undefined; unhook(); letGo(); };
  return {
    keep: put,
    leave: (typing) => put(typing) && end,
    drop() {
      if (writer) removePref(tailOf(writer));
      end();
    },
  };
}

/** For what is typed before the editor's record is open: `keep`, as the page is leaving, leaves it for the next page as a tail
 *  with its record (false: the device did not take it); `drop` once the editor's own record holds it. `base` is the text as the
 *  server has it, `screen` what the editor shows of it. */
export function leavingBeforeOpen(noteId: string, day: string): { keep(base: string, screen: string): boolean; drop(): void } {
  const page = randomUUID();
  const writer = randomUUID();
  const early = ++opened;
  const lock = holdLockUntilReleased(LOCK + page);
  let left = false;
  return {
    keep(base, screen) {
      if (left) return false;
      if (tabLocksEnded()) { left = true; void lock.then((release) => release()); }
      const was = lines(base);
      // (typed back to the text it started from: what was left before must not be sent)
      if (screen === was) { removePref(tailOf(writer)); return true; }
      const changes = onKeptText(ChangeSet.of(changedSpan(was, screen), was.length), base);
      const edit = liveEditOf(writer, 1, [], changes, textOf(base));
      const drawn = changes.apply(textOf(base)).toString();
      const record: Slot = { noteId, writer, page, base, heads: [], edits: [edit], born: { [writer]: day }, after: [], screen: drawn, rev: 0, at: Date.now() };
      return putTail(writer, { noteId, page, from: [], record, early, ...(canHoldTabLock() ? {} : { text: drawn }) });
    },
    drop() {
      removePref(tailOf(writer));
      void lock.then((release) => release());
    },
  };
}

/** Words of pages that are gone which no page can record again (a browser without Web Locks): for the person. `kept` once they are. */
export async function strandedTyping(noteId: string): Promise<{ lost: LostTyping[]; kept(): void }> {
  const writers = canHoldTabLock() ? [] : keyedPrefIds(PREFS.typingTail);
  const slots = writers.length ? await slotsOf(noteId) : [];
  const lost = writers.flatMap((writer) => {
    const tail = getPrefJson(tailOf(writer)) as Tail | null;
    if (tail?.noteId !== noteId || tail.text === undefined) return [];
    const slot = slots.find((s) => s.writer === writer);
    return slot?.screen === tail.text ? [] : [{ writer, base: slot?.base ?? "", text: tail.text }];
  });
  return { lost, kept: () => { for (const { writer } of lost) removePref(tailOf(writer)); } };
}
