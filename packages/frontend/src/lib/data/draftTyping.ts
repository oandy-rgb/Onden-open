// The editor's side of recorded typing (typingRecord.ts, typingSender.ts): while typing is sent (typingDue.ts), an open note with no
// live-editing room keeps its body here instead of in the draft's own saves. The draft only SHOWS the text, as it does for a room;
// the title still saves the ordinary way, as a write of its own. draftActions.ts asks this module and owns the draft (`seam`).
//
//   typing.join(noteId, serverText, day)   // the editor opened; `typing.text(noteId)` is what to show
//   typing.type(noteId, markdown)          // every change of the editor's
//   await typing.settle(noteId)            // before an operation or leaving: recorded, and sent or queued
//   typing.status(noteId) / unsent(noteId)
//
// The editor's text (`shown`) and the record's (`session.text`) can differ for a moment: before the record is open, while an IME
// composition keeps the editor on its old text, and when the server's merge is waiting to be shown. A change of the editor's is
// therefore always moved onto the record's text before it is recorded, so nothing the server or an earlier page added is lost.

import { ChangeSet } from "@codemirror/state";
import { changedSpan } from "../changedSpan";
import { hostCan } from "../hostCapabilities";
import { createSaveDebounce, SAVE_DEBOUNCE_MS } from "../persistScheduler";
import { todayId } from "../localDate";
import type { TypingSession } from "./typingRecord";
import type { TypingOutcome } from "./typingSender";
import { flushPendingWrites, queueTypingDue } from "./writeQueue";

export type TypingStatus = "saved" | "queued" | "saving" | "unsaved" | "rejected";

/** What this module asks of the draft. */
type TypingSeam = {
  /** Put `markdown` in the note's editor. */
  show(noteId: string, markdown: string): void;
  /** Null when no IME composition is open on the note; otherwise resolves when it is over. */
  composing(noteId: string): Promise<void> | null;
  /** The status of the note's body changed. */
  changed(noteId: string): void;
  /** The server holds all of what was typed, as `markdown`. */
  stored(noteId: string, markdown: string): void;
  online(): boolean;
};

type Note = {
  /** The editor's text, with "\n" line breaks as it counts them. */
  shown: string;
  /** The text `shown` was when the record was asked for: what a change made before it opened was made on. */
  start: string;
  session: TypingSession | null;
  opening: Promise<void>;
  status: TypingStatus;
  unregister: (() => void) | null;
  debounce: ReturnType<typeof createSaveDebounce>;
};

const lines = (text: string) => text.replaceAll("\r\n", "\n");
const changes = (from: string, to: string) => ChangeSet.of(changedSpan(from, to), from.length);

export function makeDraftTyping(seam: TypingSeam) {
  const notes = new Map<string, Note>();
  /** Notes whose editor closed with words not sent: what to show on opening again, and when their record is free. */
  const left = new Map<string, { text: string; closed: Promise<void> }>();
  const record = () => import("./typingRecord");
  const sender = () => import("./typingSender").then((m) => m.typingSender);
  // (fetched with the draft, not at the first key: that one can be typed offline)
  void record().catch(() => {});
  void sender().catch(() => {});

  /** A send of the note waits for `done`: the words are not on the device yet. */
  const holdSends = (noteId: string, done: Promise<unknown>) => void sender().then((s) => s.editorComing(noteId, done), () => {});
  const unsentOf = (note: Note) => (note.session ? note.session.unsent : note.shown !== note.start);

  function mark(noteId: string, note: Note, status: TypingStatus): void {
    if (note.status === status || notes.get(noteId) !== note) return;
    note.status = status;
    seam.changed(noteId);
  }

  /** The editor takes the record's text, between compositions. */
  function converge(noteId: string, note: Note): void {
    if (notes.get(noteId) !== note || !note.session) return;
    const text = lines(note.session.text);
    if (text === note.shown) return;
    const busy = seam.composing(noteId);
    if (busy) { void busy.then(() => converge(noteId, note)); return; }
    note.shown = text;
    seam.show(noteId, text);
  }

  /** Records the editor's change from `before` to `after`, on whatever the record holds by now. */
  function write(note: Note, before: string, after: string): void {
    const session = note.session!;
    const truth = lines(session.text);
    const change = changes(before, after);
    session.record(truth === before ? change : change.map(changes(before, truth)));
  }

  function told(noteId: string, note: Note, outcome: TypingOutcome): void {
    if (outcome === "saved") {
      if (!note.session || note.session.unsent) return;
      // (a refusal stays said until the person types again)
      if (note.status !== "rejected") mark(noteId, note, "saved");
      seam.stored(noteId, note.session.text);
    } else mark(noteId, note, outcome);
  }

  async function open(noteId: string, note: Note, text: string, day: string, after: Promise<void>): Promise<void> {
    await after;
    const [{ openTyping }, typingSender] = await Promise.all([record(), sender()]);
    const session = await openTyping(noteId, { text, day });
    note.session = session;
    note.unregister = typingSender.editorOpened(noteId, { session, show: () => converge(noteId, note), told: (outcome) => told(noteId, note, outcome) });
    const typed = note.shown;
    if (typed !== note.start) {
      const truth = lines(session.text);
      session.record(truth === note.start ? changes(note.start, typed) : changes(note.start, typed).map(changes(note.start, truth)));
    }
    left.delete(noteId);
    converge(noteId, note);
    // words an earlier page left, or typed while this one opened
    if (session.unsent) void deliver(noteId, note);
  }

  /** What is typed goes to the device, then to the server (or its row into the queue). */
  async function deliver(noteId: string, note: Note): Promise<void> {
    note.debounce.cancel();
    try {
      await note.opening;
      const session = note.session!;
      await session.written();
      if (!session.unsent) { if (note.status !== "rejected") mark(noteId, note, "saved"); return; }
      mark(noteId, note, !session.onDevice ? "unsaved" : seam.online() ? "saving" : "queued");
      if (hostCan("deviceSync")) await (await sender()).send(noteId);
      else await queueTypingDue(noteId, { andSend: true });
    } catch (error) {
      console.warn("[onden] typing could not be sent yet", error);
    }
  }

  function join(noteId: string, text: string, day = todayId()): void {
    if (notes.has(noteId)) return;
    const before = left.get(noteId);
    const start = lines(before?.text ?? text);
    const note: Note = {
      shown: start, start, session: null, opening: Promise.resolve(), status: before ? "queued" : "saved",
      unregister: null, debounce: createSaveDebounce(SAVE_DEBOUNCE_MS.overview),
    };
    notes.set(noteId, note);
    note.opening = open(noteId, note, text, day, before?.closed ?? Promise.resolve());
    holdSends(noteId, note.opening);
    note.opening.catch((error) => console.warn("[onden] the typing record could not be opened", error));
  }

  /** The editor closed: the record stays on the device and is sent as any gone page's is. */
  function leave(noteId: string): void {
    const note = notes.get(noteId);
    if (!note) return;
    note.debounce.cancel();
    notes.delete(noteId);
    let unsent = false;
    const stored = note.opening.then(async () => {
      unsent = note.session!.unsent;
      // (this page's sender no longer offers it: the next delivery takes the closed record in)
      note.unregister?.();
      await note.session!.close();
    });
    holdSends(noteId, stored);
    const closed = stored.then(async () => {
      if (!unsent) return;
      if (hostCan("deviceSync")) await (await sender()).send(noteId);
      else await queueTypingDue(noteId, { andSend: true });
    }).catch((error) => console.warn("[onden] typing of a closed note could not be sent yet", error));
    if (unsentOf(note)) {
      const entry = { text: note.shown, closed };
      left.set(noteId, entry);
      void closed.then(() => { if (left.get(noteId) === entry) left.delete(noteId); });
    }
  }

  /** Recorded, and accepted or queued. `ok` false: refused, or held by nothing that outlives the page. */
  async function settle(noteId: string): Promise<{ ok: boolean; text: string }> {
    const note = notes.get(noteId);
    if (!note) return { ok: true, text: "" };
    await deliver(noteId, note);
    // (with a queue, the row's turn comes after the writes made before it: wait for that round)
    if (!hostCan("deviceSync")) await flushPendingWrites().catch(() => {});
    const { session } = note;
    if (!session) return { ok: note.shown === note.start, text: note.shown };
    const kept = session.onDevice && !hostCan("deviceSync");
    return { ok: note.status !== "rejected" && (!session.unsent || kept), text: note.shown };
  }

  return {
    has: (noteId: string): boolean => notes.has(noteId),
    ids: (): string[] => [...notes.keys()],
    /** What the editor of the note should show: its open record's text, or what a closed one has not sent. */
    text: (noteId: string): string | undefined => notes.get(noteId)?.shown ?? left.get(noteId)?.text,
    status: (noteId: string): TypingStatus => notes.get(noteId)?.status ?? "saved",
    unsent(noteId: string): boolean {
      const note = notes.get(noteId);
      return note ? unsentOf(note) : left.has(noteId);
    },

    join,
    leave,
    settle,

    /** A change of the editor's: `markdown` is its whole text now. */
    type(noteId: string, markdown: string): void {
      const note = notes.get(noteId);
      if (!note) return;
      const before = note.shown;
      note.shown = lines(markdown);
      if (note.shown === before) return;
      if (note.session) {
        write(note, before, note.shown);
        converge(noteId, note);
      }
      mark(noteId, note, "unsaved");
      note.debounce.run(() => { void deliver(noteId, note); });
    },

    /** Send what is typed, without waiting for an answer. */
    send(noteId: string): void {
      const note = notes.get(noteId);
      if (note && unsentOf(note)) void deliver(noteId, note);
    },

    /** Before an operation that must come after the typing (a delete): its row enters the write order now. */
    sendNow(noteId: string): void {
      const note = notes.get(noteId);
      if (!note || !unsentOf(note)) return;
      if (!hostCan("deviceSync")) void queueTypingDue(noteId, { andSend: true }).catch(() => {});
      void deliver(noteId, note);
    },

    /** The server's `text` replaced the note (a restore, another writer's version of an idle note): a new record starts on it. */
    adopt(noteId: string, text: string): void {
      const note = notes.get(noteId);
      if (!note || note.shown === lines(text)) return;
      leave(noteId);
      left.delete(noteId);
      join(noteId, text);
    },

    clear(): void {
      for (const note of notes.values()) { note.debounce.cancel(); note.unregister?.(); }
      notes.clear();
      left.clear();
    },
  };
}
