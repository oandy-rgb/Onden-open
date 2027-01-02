// The editor's side of recorded typing (typingRecord.ts, typingSender.ts): while typing is sent (typingDue.ts), an open note with no
// live-editing room keeps its body here instead of in the draft's own saves. The draft only SHOWS the text, as it does for a room;
// the title still saves the ordinary way, as a write of its own. draftActions.ts asks this module and owns the draft (`seam`).
//
//   typing.join(noteId, serverText, day)   // the editor opened; `typing.text(noteId)` is what to show
//   typing.type(noteId, markdown)          // every change of the editor's
//   await typing.settle(noteId)            // before an operation or leaving: recorded, and sent or queued
//   typing.status(noteId) / unsent(noteId)
//   await typing.opened(noteId)            // from here `unsent` also counts what earlier pages left
//   typing.rowsChanged()                   // the store's rows changed: unsent words are laid on them again
//
// Words not sent are also laid on the note's row in the store, so a list or a card reads them, as it reads a queued save. Only the
// records on this device say which notes those are: nothing of it is written to the local copy.
//
// What needs the record (opening it, sending it) is in draftTypingRecord.ts, loaded with the draft and not at boot.
//
// A record that cannot be opened (its code did not load, the device will not give it) is tried once more; then the body goes to
// the draft's own saves (`seam.keep`), with everything typed and the text it was typed on. So do words a leaving page has no
// other way to keep yet.
//
// The editor's text (`shown`) and the record's (`session.text`) can differ for a moment: before the record is open, while an IME
// composition keeps the editor on its old text, and when the server's merge is waiting to be shown. A change of the editor's is
// therefore always moved onto the record's text before it is recorded, so nothing the server or an earlier page added is lost.

import { hostCan } from "../hostCapabilities";
import { createSaveDebounce, SAVE_DEBOUNCE_MS } from "../persistScheduler";
import { todayId } from "../localDate";
import { onPageHide } from "../pageHide";
import type { TypingSession } from "./typingRecord";
import { lines } from "./typingDue";
import { queueTypingDue } from "./writeQueue";

/** There is no "rejected": words the server refuses leave the record for the recovery panel (typingSender.ts), so nothing of them is
 *  typing still to be saved, and whether the note is saved is asked of what the record still holds. */
export type TypingStatus = "saved" | "queued" | "saving" | "unsaved";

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
  /** Put unsent words on the note's row (nothing where the row is not there, or has no body). */
  lay(noteId: string, markdown: string): void;
  /** The note's row has a body and it is not `markdown`, and no editor shows the note. */
  differs(noteId: string, markdown: string): boolean;
  /** No record holds this note's typing: the draft's own saves keep the body from here on, and `text`, typed on `base`, is saved
   *  now (`leaving`: the page is going). True once the device or the server has it, in the note or in the recovery panel. */
  keep(noteId: string, base: string, text: string, leaving: boolean): Promise<boolean>;
  /** Waits for the draft's own saves of the note; false when one was refused. */
  settled(noteId: string): Promise<boolean>;
};

/** One editor of a note, open or closed again. */
export type Editor = {
  /** Its text, with "\n" line breaks as it counts them. */
  shown: string;
  /** The text `shown` was when the record was asked for: what a change made before it opened was made on. */
  start: string;
  /** `start` as the server gave it, line breaks and all: what words no record holds are kept against. */
  kept: string;
  /** `start` has words a closed editor of the note had not sent, so this one has words to send before it types any. */
  carried: boolean;
  /** What it showed after each change made since, until the record is open. */
  early: string[];
  session: TypingSession | null;
  opening: Promise<void>;
  status: TypingStatus;
  /** How many refusals have moved words out of its record (draftTypingRecord.ts counts them). */
  refusals: number;
  unregister: (() => void) | null;
  /** Takes the record's text into the editor; set once the record is open. */
  converge: (() => void) | null;
  /** What keeps the typing of a page that leaves before the record is open. */
  leaving: { keep(base: string, screen: string): boolean; drop(): void } | null;
  debounce: ReturnType<typeof createSaveDebounce>;
  /** How many times it has asked for its words to be sent, and how many of those a save has answered (typingSender.ts
   *  `TypingPace`). */
  asks: number;
  answered: number;
  /** The writer of the record this editor goes on with (a left room's, on the device and unsent before the record is open). */
  resume: string | undefined;
  /** The draft keeps the body now (`giveBack`): nothing is opened or recorded for this one any more. */
  givenBack: boolean;
};

/** All this module holds of one note, across its editors. */
export type Held = {
  editor?: Editor | undefined;
  /** Editors (open, or closed again) whose typing no record holds yet. */
  unrecorded: Set<Editor>;
  /** The text the first words no record holds yet were typed on. Not the row, which may read them. */
  base?: string | undefined;
  /** Closed with words not sent: what to show on opening again. */
  left?: { text: string } | undefined;
  /** A record being closed. A new one waits for that, never for the send: a send waits for the record being opened. */
  closing?: Promise<void> | undefined;
  /** The unsent words last laid on the note's row. */
  laid?: string | undefined;
};

function warn(what: string) { return (error: unknown) => console.warn(what, error); }

export function makeDraftTyping(seam: TypingSeam) {
  const held = new Map<string, Held>();
  const of = (noteId: string): Held => {
    const found = held.get(noteId) ?? { unrecorded: new Set<Editor>() };
    held.set(noteId, found);
    return found;
  };
  const editorOf = (noteId: string) => held.get(noteId)?.editor;
  /** What was left for the next page of a body given to the draft, until the draft's save of it is held. */
  const handed = new Map<string, { capture: NonNullable<Editor["leaving"]>; base: string }>();
  let loaded: Promise<typeof import("./draftTypingRecord")> | undefined;
  /** Loaded once; one that failed is asked for again the next time. */
  const record = () => (loaded ??= import("./draftTypingRecord").catch((error: unknown) => { loaded = undefined; throw error; }));
  // (fetched with the draft, not at the first key: that one can be typed offline)
  // (after this module's importers are set up: the record's code imports back into the data layer)
  queueMicrotask(() => void record().catch(() => {}));

  let watching = false;
  /** (from the first note opened on) */
  const watchLeaving = () => {
    if (watching) return;
    watching = true;
    onPageHide(() => {
      for (const [noteId, { unrecorded }] of held) {
        for (const editor of unrecorded) {
          if (editor.session) continue;
          if (editor.leaving) editor.leaving.keep(editor.kept, editor.shown);
          else if (editor.shown !== editor.start) giveBack(noteId, editor, true);
        }
      }
    });
  };

  /** The body goes to the draft's own saves: what the editor of the note shows, or what a closed one had typed. */
  function giveBack(noteId: string, editor: Editor, leaving = false): void {
    if (editor.givenBack) return;
    const note = of(noteId);
    const text = note.editor?.shown ?? note.left?.text ?? editor.shown;
    const base = note.base ?? editor.kept;
    const captures: NonNullable<Editor["leaving"]>[] = [];
    // (and every other one whose record is not open: `text` has its words, and giving it back later would put its older text over this)
    const waiting = [...note.unrecorded].filter((each) => !each.session);
    for (const each of new Set([editor, ...(note.editor ? [note.editor] : []), ...waiting])) {
      each.givenBack = true;
      each.debounce.cancel();
      note.unrecorded.delete(each);
      if (each.leaving) captures.push(each.leaving);
    }
    // the page may go before the draft's save is on the device: kept as a leaving page keeps it, until that save is. Once one
    // capture has it all, the others would only bring the earlier words a second time
    if (captures[0]?.keep(base, text)) for (const other of captures.splice(1)) other.drop();
    const own = captures[0] && { capture: captures[0], base };
    if (own) handed.set(noteId, own);
    note.editor = note.left = note.base = note.laid = undefined;
    void seam.keep(noteId, base, lines(base) === text ? base : text, leaving).then((kept) => {
      if (!kept) return;
      for (const capture of captures) capture.drop();
      if (handed.get(noteId) === own) handed.delete(noteId);
    });
  }

  /** A send of the note waits for `done`: the words are not on the device yet. */
  const holdSends = (noteId: string, done: Promise<unknown>) => void record().then((m) => m.holdSends(noteId, done), () => {});
  const unsentOf = (editor: Editor) => (editor.session ? editor.session.unsent : !!editor.resume || editor.shown !== editor.start);
  const unsentRecorded = (noteId: string): boolean => {
    const editor = editorOf(noteId);
    return editor ? unsentOf(editor) : !!held.get(noteId)?.left;
  };

  function mark(noteId: string, editor: Editor, status: TypingStatus): void {
    if (editor.status === status || editorOf(noteId) !== editor) return;
    editor.status = status;
    seam.changed(noteId);
  }

  function lay(noteId: string, text: string): void {
    of(noteId).laid = text;
    seam.lay(noteId, text);
  }

  /** What draftTypingRecord.ts moves of this module. */
  const core: TypingCore = {
    relayed: false, reading: false, seam, held, editorOf, mark, lay,
  };

  /** What is typed goes to the device, then to the server (or its row into the queue). */
  async function deliver(noteId: string, editor: Editor): Promise<void> {
    editor.debounce.cancel();
    await record().then((m) => m.deliver(core, noteId, editor)).catch(warn("typing not sent"));
  }

  /** `given`: `text` is what to build on, whatever a closed editor of the note showed. `resume`: `text` is what this record of the
   *  device draws, which goes on in this editor. */
  function join(noteId: string, text: string, day = todayId(), given = false, resume?: string): void {
    if (editorOf(noteId)) return;
    const note = of(noteId);
    const before = given ? undefined : note.left;
    const start = lines(before?.text ?? text);
    const kept = lines(text) === start ? text : start;
    const editor: Editor = {
      shown: start, start, kept, carried: !!before, early: [], session: null, opening: Promise.resolve(), status: resume ? "unsaved" : before ? "queued" : "saved", refusals: 0,
      unregister: null, converge: null, leaving: null, debounce: createSaveDebounce(SAVE_DEBOUNCE_MS.overview), asks: 0, answered: 0, givenBack: false, resume,
    };
    note.base ??= kept;
    note.editor = editor;
    note.unrecorded.add(editor);
    watchLeaving();
    const after = note.closing ?? Promise.resolve();
    // (once more where its code did not load)
    editor.opening = record().catch(record).then((m) => m.openRecord(core, noteId, editor, text, day, after));
    holdSends(noteId, editor.opening);
    editor.opening.catch((error) => { warn("typing not kept")(error); giveBack(noteId, editor); });
  }

  /** The editor closed: the record stays on the device and is sent as any gone page's is. */
  function leave(noteId: string): void {
    const note = held.get(noteId);
    const editor = note?.editor;
    if (!note || !editor) return;
    editor.debounce.cancel();
    note.editor = undefined;
    const stored = editor.opening.then(async () => (await record()).closeRecord(editor));
    holdSends(noteId, stored);
    const free = stored.then(() => {}, () => {});
    note.closing = free;
    void free.then(() => { if (note.closing === free) note.closing = undefined; });
    const entry = unsentOf(editor) ? { text: editor.shown } : undefined;
    if (entry) {
      note.left = entry;
      lay(noteId, editor.shown);
    }
    void stored.then((unsent) => (unsent ? record().then((m) => m.sendOut(noteId)) : undefined))
      .catch(warn("typing not sent"))
      .then(() => { if (entry && note.left === entry) note.left = undefined; });
  }

  /** Recorded, and accepted, queued, or refused and moved to recovery. `ok` false: held by nothing that outlives the page, or
   *  refused while this was waiting: what was asked for on those words does not go on without them. Asked again, it is settled. */
  async function settle(noteId: string): Promise<{ ok: boolean; text: string }> {
    const editor = editorOf(noteId);
    if (!editor) return { ok: true, text: "" };
    const { refusals } = editor;
    await deliver(noteId, editor);
    // (given back, too, where the record's code did not load)
    if (editor.givenBack) return { ok: await seam.settled(noteId), text: editor.shown };
    const { ok, text } = await (await record()).settled(editor);
    return { ok: ok && editor.refusals === refusals, text };
  }

  return {
    has: (noteId: string): boolean => !!editorOf(noteId),
    ids: (): string[] => [...held].flatMap(([id, note]) => (note.editor ? [id] : [])),
    /** What the editor of the note should show: its open record's text, or what a closed one has not sent. */
    text: (noteId: string): string | undefined => editorOf(noteId)?.shown ?? held.get(noteId)?.left?.text,
    status: (noteId: string): TypingStatus => editorOf(noteId)?.status ?? "saved",
    /** Also true while the editor opens on words a closed one had not sent: no text from outside takes the note over then. */
    unsent(noteId: string): boolean {
      const editor = editorOf(noteId);
      return unsentRecorded(noteId) || (!!editor && !editor.session && editor.carried);
    },
    /** `unsent`, as far as the record can say: right once it is open (a room asks then). */
    unsentRecorded,

    /** Resolves once the editor's record is open, or given up on: `unsent` does not know of an earlier page's words before. */
    opened: (noteId: string): Promise<void> => editorOf(noteId)?.opening.catch(() => {}) ?? Promise.resolve(),

    /** `unsent`, asked of the device: words of an earlier page another page has sent since are not unsent any more. */
    async unsentNow(noteId: string): Promise<boolean> {
      const editor = editorOf(noteId);
      if (!editor) return !!held.get(noteId)?.left;
      await editor.opening.catch(() => {});
      return editor.session && editorOf(noteId) === editor ? editor.session.unsentNow() : unsentOf(editor);
    },

    join,
    leave,
    /** The draft keeps the note's body and it now reads `markdown`: what was left for the next page says the same, or that
     *  page would send the earlier words over these. */
    draftTyped(noteId: string, markdown: string): void {
      const own = handed.get(noteId);
      own?.capture.keep(own.base, lines(markdown));
    },
    /** Words were left on the device for a note no editor shows: sent now, or by the queue's row for them. */
    sendLeft: (noteId: string): Promise<void> => record().then((m) => m.sendOut(noteId)).catch(warn("typing not sent")),
    /** The draft keeps the body of a closed note now: its unsent words are not shown from here any more. */
    forget(noteId: string): void {
      const note = held.get(noteId);
      if (note) note.left = note.base = note.laid = undefined;
    },
    settle,

    rowsChanged(): void { void record().then((m) => m.rowsChanged(core)).catch(warn("typing not shown")); },

    /** A change of the editor's: `markdown` is its whole text now. */
    type(noteId: string, markdown: string): void {
      const editor = editorOf(noteId);
      if (!editor) return;
      const before = editor.shown;
      editor.shown = lines(markdown);
      if (editor.shown === before) return;
      if (editor.session) {
        editor.session.typed(before, editor.shown);
        editor.converge?.();
      } else editor.early.push(editor.shown);
      mark(noteId, editor, "unsaved");
      editor.debounce.run(() => { void deliver(noteId, editor); });
    },

    /** Send what is typed, without waiting for an answer. */
    send(noteId: string): void {
      const editor = editorOf(noteId);
      if (editor && unsentOf(editor)) void deliver(noteId, editor);
    },

    /** Before an operation that must come after the typing (a delete): its row enters the write order now. */
    sendNow(noteId: string): void {
      const editor = editorOf(noteId);
      if (!editor || !unsentOf(editor)) return;
      if (!hostCan("deviceSync")) void queueTypingDue(noteId, { andSend: true }).catch(() => {});
      void deliver(noteId, editor);
    },

    /** The server's `text` replaced the note (a restore, another writer's version of an idle note): a new record starts on it.
     *  Only for a note with nothing unsent: unsent words are in the old record and `text` does not have them. */
    adopt(noteId: string, text: string): void {
      const editor = editorOf(noteId);
      if (!editor || editor.shown === lines(text)) return;
      leave(noteId);
      of(noteId).left = undefined;
      join(noteId, text, todayId(), true);
    },

    clear(): void {
      for (const { editor, unrecorded } of held.values()) {
        editor?.debounce.cancel();
        editor?.unregister?.();
        // (a record still being opened has no note to go to any more)
        for (const each of unrecorded) each.givenBack = true;
      }
      held.clear();
      handed.clear();
      core.relayed = false;
    },
  };
}

/** What draftTypingRecord.ts is given (see `core` above). */
export type TypingCore = {
  /** The first rows of the page have had the unsent words of earlier pages laid on them. */
  relayed: boolean;
  /** Such a laying is under way. */
  reading: boolean;
  seam: TypingSeam;
  held: ReadonlyMap<string, Held>;
  editorOf(noteId: string): Editor | undefined;
  mark(noteId: string, editor: Editor, status: TypingStatus): void;
  lay(noteId: string, text: string): void;
};
