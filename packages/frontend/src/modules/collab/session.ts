// One editor's visit to a note's room: join, take the room's text, send what is typed, take what others typed, show their
// carets, and leave. Framework-free (the React side is CollabBridge.tsx) and fed its transport, so the tests drive it without a
// server. What it never does: store the note (the room does, as ordinary body saves), say "saved" on its own word (only the
// room's `saved` frame does), or hold a change back from another person's rebase (the engine moves it).
//
// Rules this file keeps (docs/architecture/realtime-collab.md):
//  - the room's updates are taken one at a time and, while an IME is composing, not at all: they wait, and are taken the moment
//    the composition ends, so a remote edit never breaks a phrase half-typed;
//  - the editor never goes on alone after a break it cannot mend: a refusal, a version the room cannot place, or a closed room ends
//    the session and the text goes back to ordinary saving and merging. A lost connection is not such a break where the engine
//    stays through it: the room is asked again until it answers (`reconnect`). Otherwise a few seconds without it ends the session;
//  - leaving does not strand typing: what the room has not stored is waited for, and only if that fails is it saved the ordinary way.

import { ChangeSet, type Extension, Text, Transaction } from "@codemirror/state";
import { changedSpan } from "../../lib/changedSpan";
import type { LiveEdit } from "@onden/markdown/replay";
import { TYPING_MAX_UPDATES } from "@onden/markdown/contract";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import type { CollabFrame, CollabJoin, CollabParticipant } from "@onden/contract";
import { composingEnded, composingField, trackComposing } from "../../lib/editorComposing";
import { clientEngineFor, FOLLOWED_ENGINES, type CollabClientEngine, type TypingWindow } from "./engine";
import { registerModuleState } from "../../lib/moduleState";
import { cursorDecorations, remoteCursors, setRemoteCursors, type RemoteCursor } from "./cursors";

/** What the session asks of the server (lib/data collabChannel; a fake in the tests). */
export interface CollabTransport {
  join(noteId: string, engines: readonly string[]): Promise<CollabJoin>;
  send(noteId: string, clientId: string, version: number, changes: unknown[], key: string, init?: { keepalive?: boolean }): Promise<{ version: number }>;
  cursor(noteId: string, clientId: string, version: number, anchor: number, head: number): Promise<{ placed: boolean }>;
  leave(noteId: string, clientId: string): void;
  here(noteId: string, clientId: string): Promise<unknown>;
  openStream(noteId: string, clientId: string, since: number, handlers: { frame: (frame: CollabFrame) => void; down: () => void; up: () => void }): () => void;
  newBatchKey(): string;
  failure(error: unknown): "behind" | "refused" | "gone" | "offline";
}

/** What the session asks of the note's draft (holdNoteForRoom, lib/data/draftRoomHold.ts). */
type CollabHold = import("../../lib/data/draftRoomHold").RoomHold;
type RoomLeft = import("../../lib/data/roomLeave").RoomLeft;

/** What the session asks of the editor component. */
interface CollabHost {
  view(): EditorView | null;
  /** Install the extension (or, with null, remove it and the room's text stops being the editor's own). */
  attach(extension: Extension | null): void;
}

/** Why a session ended. "left" is the person moving on; the rest are the room's or the connection's doing. */
export type EndReason = "left" | "connection" | "behind" | "refused" | "removed" | "save_refused" | "gone";

type CollabTiming = {
  /** Typing is sent this long after the last keystroke. */
  sendDebounceMs: number;
  /** A batch the room has not given back is sent again after this long (same key: the room takes it once). */
  resendMs: number;
  cursorMs: number;
  /** No room for this long (stream down, or sends failing): the room is asked again, or the session ends. */
  troubleMs: number;
  /** No frame at all for this long (the room sends a heartbeat every 15 s) means the stream is dead: open it again. */
  silenceMs: number;
  /** Leaving, signing out: how long to wait for the room to store this editor's text. */
  settleMs: number;
};
const COLLAB_TIMING: CollabTiming = { sendDebounceMs: 120, resendMs: 3000, cursorMs: 150, troubleMs: 8000, silenceMs: 60_000, settleMs: 8000 };

type CollabOptions = {
  noteId: string;
  host: CollabHost;
  transport: CollabTransport;
  hold: (noteId: string) => CollabHold | null;
  /** The people in the room besides this editor: a name and a colour slot each, one entry per person. */
  onOthers: (others: { name: string; slot: number }[]) => void;
  /** `mayRejoin` false: a page with its own copy of the note, whose room writes start from the ordinary save: it joins again only when
   *  the note is opened again. */
  onEnd: (reason: EndReason, mayRejoin: boolean) => void;
  timing?: Partial<CollabTiming>;
};

type StartResult = "joined" | "raced" | "unavailable";

const SEND_RETRY_MS = [500, 1000, 2000, 2000];
/** This many tries in a row against a server that answers (a stream that brought nothing, typing that did not get through), and it
 *  is taken that the room cannot be had here. */
const FRUITLESS_TRIES = 3;

/** What one request carries of a list of updates, from `from` on. */
const batchAt = (updates: readonly unknown[], from = 0, size = TYPING_MAX_UPDATES): unknown[] => updates.slice(from, from + size);

const endFor = (why: "behind" | "refused" | "gone"): "behind" | "refused" => (why === "behind" ? "behind" : "refused");

/** After a session of this note ended for `reason`: how long to wait before joining again, or null to leave the note to ordinary saving.
 *  `tries`: how many times in a row that has been done. Only what a new join can mend: the room was lost, not the person's right to it. */
export function rejoinDelay(reason: EndReason, tries: number): number | null {
  return reason === "behind" || reason === "connection" ? [1000, 2000, 5000, 10_000, 30_000][tries] ?? null : null;
}

/** Notes this page is still handing back to their room (stop). The next visit to one waits: the draft is held until then. */
const departures = new Map<string, Promise<unknown>>();
registerModuleState({ name: "collabDepartures", scope: "page", clear: () => departures.clear() });

export class CollabSession {
  private readonly timing: CollabTiming;
  private phase: "starting" | "live" | "handoff" | "over" = "starting";
  private view: EditorView | null = null;
  private clientId = "";
  private canEdit = false;
  /** The page's backend keeps its own copy of the note (roomLeave.ts), and a batch of the list may be in the room. */
  private ownCopy = false;
  private batchOut = false;
  /** The room's engine, known from the join on. */
  private engine!: CollabClientEngine;
  private hold: CollabHold | null = null;
  /** Set where what is left goes as a typing record (RoomLeft `typing`). */
  private typing: { window: TypingWindow; epoch: string; born: Record<string, string> } | null = null;
  private participants = new Map<string, CollabParticipant>();
  private stamps = new Map<string, number>();
  private queue: CollabFrame[] = [];
  private closeStream: (() => void) | null = null;
  /** The newest room version the room has said the note holds. Only its `saved` frame moves it: see `noteHolds`. */
  private savedVersion = 0;
  /** After stop(): the room version the note must hold before this page may take the text it left with as saved. */
  private leavingVersion = 0;
  /** The room's text at the version this editor has taken in, without unconfirmed changes. An echo alone does not mean the note was saved. */
  private synced: Text = Text.empty;
  // From the first change the room has not stored onwards (anyone's: the editor shows them all, and saving another person's
  // unstored words would put them in the note twice), keep changes, not a copy of the document per keystroke.
  private recovery: { base: Text; pending: { version: number; changes: ChangeSet; own: boolean }[] } | null = null;
  /** While an IME composes: how many of this editor's unconfirmed updates were made before it began (those are text; what follows is not yet). */
  private settledCount: number | null = null;
  private sending = false;
  private lastSent: { base: number; count: number; key: string; at: number } | null = null;
  private lastCursor: { version: number; anchor: number; head: number } | null = null;
  private cursorWaiting = false;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;
  private troubleTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private streamOk = true;
  private sendOk = true;
  /** Streams opened anew since the last frame, and times the server answered while typing still did not get through. */
  private reopened = 0;
  private unsent = 0;
  /** The connection has been gone for `troubleMs`: the others are not shown until it is back. */
  private away = false;
  private lastFrameAt = 0;
  private storedWaiters: Array<(stored: boolean) => void> = [];
  /** While live: those waiting for this person's own words (settle), asked again whenever the status is. */
  private ownWaiters = new Set<() => void>();
  private leftAtStop: RoomLeft | null = null;
  /** The room ended because someone's words may not be saved: nobody writes another person's words for them. */
  private refusedSave = false;
  /** How many times this person has changed the text here. */
  private ownEdits = 0;
  /** Handoff: wakes the wait for the room to store the last words. */
  private ownThenWait: (() => void) | null = null;

  constructor(private readonly o: CollabOptions) {
    this.timing = { ...COLLAB_TIMING, ...o.timing };
  }

  /** Joins the room and takes its text. "raced": the person typed while joining, or this note's last visit was still being
   *  handed back, so the text they have may not be saved yet: save it and try again. "unavailable": no room (offline, no access, the note is not a note a room can hold). */
  async start(): Promise<StartResult> {
    // The visit before this one is still being handed back: once it is, what was typed meanwhile has to be saved before the
    // room's text may replace the editor's, so the caller starts over.
    const going = departures.get(this.o.noteId);
    if (going) { await going; return this.phase === "starting" ? "raced" : "unavailable"; }
    const view = this.o.host.view();
    if (!view) return "unavailable";
    const before = view.state.doc.toString();
    let joined: CollabJoin;
    try { joined = await this.o.transport.join(this.o.noteId, FOLLOWED_ENGINES); } catch { return "unavailable"; }
    let engine: CollabClientEngine;
    try { engine = await clientEngineFor(joined.engine); } catch { this.o.transport.leave(this.o.noteId, joined.client_id); return "unavailable"; }
    if (this.phase !== "starting") { this.o.transport.leave(this.o.noteId, joined.client_id); return "unavailable"; }
    // (a word being composed counts as typing too: the room's text must not be put under it)
    if (view.state.doc.toString() !== before || view.composing) { this.o.transport.leave(this.o.noteId, joined.client_id); return "raced"; }
    const hold = this.o.hold(this.o.noteId);
    if (!hold) { this.o.transport.leave(this.o.noteId, joined.client_id); return "unavailable"; }

    this.view = view;
    this.hold = hold;
    this.clientId = joined.client_id;
    this.canEdit = joined.can_edit;
    this.ownCopy = joined.own_copy === true;
    this.engine = engine;
    this.synced = Text.of(joined.doc.split("\n"));
    // (not for a page with its own copy of the note: what may be written into that copy is roomLeave.ts's to say)
    // (no `start`: a server from before it told one)
    const typing = joined.typing ?? joined.typing_unstored;
    if (typing?.start && !this.ownCopy && engine.typingWindow) {
      // (only `typing` says the note holds `doc`)
      this.typing = { window: engine.typingWindow({ start: typing.start, ...(joined.typing ? { stored: { text: joined.doc, version: joined.version } } : {}) }), epoch: typing.epoch, born: typing.born };
    }
    for (const p of joined.participants) this.participants.set(p.client_id, p);
    this.phase = "live";
    // The room's text becomes the editor's: only the span that differs, so the caret and the scroll stay where they were. It is
    // not this person typing (remote), and it comes before the engine starts counting what this editor changes.
    if (joined.doc !== before) replaceDifference(view, before, joined.doc);
    this.o.host.attach([
      this.engine.extension({ version: joined.version, clientID: joined.client_id, history: joined.history }),
      cursorDecorations,
      composingField,
      trackComposing,
      EditorView.updateListener.of((update) => this.viewUpdated(update)),
    ]);
    hold.onEdit(text => {
      if (!this.canEdit || this.phase !== "live" || this.composing()) return false;
      view.dispatch({ changes: changedSpan(view.state.doc.toString(), text) });
      return true;
    });
    hold.onSettle(() => this.settle());
    this.lastFrameAt = Date.now();
    this.openStream(joined.version);
    this.watch();
    this.publishOthers();
    this.refreshStatus();
    return "joined";
  }

  /** The person moves on (another note, the preview, closing the editor). What they typed is still stored: the session
   *  gives the room its last words and waits for the room to say it has stored them, in the background. */
  stop(): void {
    if (this.phase === "starting") { this.phase = "over"; return; }
    if (this.phase !== "live") return;
    const view = this.view!;
    const pending = this.engine.unconfirmed(view.state);
    const base = this.engine.confirmedVersion(view.state);
    // (the handoff below sends what is waiting)
    if (pending) this.batchOut = true;
    const left = this.leftover() ?? this.record();
    this.quiet();
    this.o.host.attach(null);
    this.phase = "handoff";
    this.hold?.handoff(left);
    this.leftAtStop = left;
    this.leavingVersion = base;
    if (!pending && this.queue.length === 0 && this.noteHolds(this.leavingVersion)) { this.finishHandoff(true); return; }
    const gone = this.settle().then(() => { if (departures.get(this.o.noteId) === gone) departures.delete(this.o.noteId); });
    departures.set(this.o.noteId, gone);
    void this.handoff(pending ? { base, changes: [...pending] } : null);
  }

  /** Send what is typed now, without waiting for the pause (the page is being hidden). Does not leave the room. */
  flushNow(): void {
    if (this.phase !== "live") return;
    void this.transmit(true);
  }

  /** Until the room has stored what this person typed, or gives up (sign-out, reload). True when it is stored and they
   *  typed nothing more while this waited. What others type meanwhile does not count. */
  settle(): Promise<boolean> {
    if (this.phase === "handoff") return new Promise(resolve => this.storedWaiters.push(resolve));
    if (this.phase !== "live") return Promise.resolve(false);
    const before = this.ownEdits;
    return this.untilStored(this.timing.settleMs).then((stored) => stored && this.ownEdits === before);
  }

  // ── the room's frames ────────────────────────────────────────────────────

  private openStream(since: number): void {
    this.closeStream?.();
    this.streamOk = true;
    this.closeStream = this.o.transport.openStream(this.o.noteId, this.clientId, since, {
      frame: (frame) => this.onFrame(frame),
      down: () => { this.streamOk = false; this.updateTrouble(); },
      up: () => { this.streamOk = true; this.updateTrouble(); },
    });
  }

  private composing(): boolean {
    const view = this.view;
    return !!view && (view.composing || view.state.field(composingField, false) === true);
  }

  private onFrame(frame: CollabFrame): void {
    this.lastFrameAt = Date.now();
    this.reopened = 0;
    if (this.phase === "handoff") { this.handoffFrame(frame); return; }
    if (this.phase !== "live") return;
    // Answered at once, composing or not: it is how the room knows this page is still here, and a timer of a page in the background would be late.
    if (frame.kind === "heartbeat") { void this.o.transport.here(this.o.noteId, this.clientId).catch(() => {}); return; }
    // An IME is composing: whatever the room says waits, in order, and is taken the moment the composition ends.
    if (this.composing()) { this.queue.push(frame); return; }
    this.handle(frame);
  }

  private drain(): void {
    while (this.phase === "live" && this.queue.length > 0 && !this.composing()) this.handle(this.queue.shift()!);
  }

  private handle(frame: CollabFrame): void {
    const view = this.view!;
    switch (frame.kind) {
      case "updates": {
        const engine = this.engine;
        let confirmed = engine.confirmedVersion(view.state);
        try {
          frame.updates.forEach((u, i) => {
            const version = frame.from + i;
            if (version < confirmed) return; // seen already: a replay after a break
            if (version > confirmed) throw new RangeError("a gap in the room's updates");
            const { transaction, changes } = engine.receive(view.state, { clientID: u.client_id, changes: u.changes });
            view.dispatch(transaction);
            const own = u.client_id === this.clientId;
            if (own && this.settledCount) this.settledCount--;
            if (version + 1 > this.savedVersion) this.recovery ??= { base: this.synced, pending: [] };
            this.recovery?.pending.push({ version: version + 1, changes, own });
            this.synced = changes.apply(this.synced);
            this.typing?.window.took(version + 1, u.changes);
            confirmed++;
          });
        } catch {
          this.end("behind");
          return;
        }
        if (!engine.unconfirmed(view.state)) this.batchOut = false;
        this.refreshStatus();
        if (engine.unconfirmed(view.state)) this.scheduleSend();
        if (this.cursorWaiting) this.scheduleCursor();
        return;
      }
      case "cursors": {
        const confirmed = this.engine.confirmedVersion(view.state);
        // A caret is a hint. Where this editor's unsent edits no longer replay on the room's (engine B), these are not drawn; the room's next
        // update is what ends the session if it really cannot go on.
        let at: (pos: number) => number | null;
        try { at = this.engine.fromRoom(view.state); } catch { return; }
        const list: RemoteCursor[] = [];
        for (const c of frame.cursors) {
          const who = this.participants.get(c.client_id);
          if (!who || c.client_id === this.clientId || c.version !== confirmed) continue;
          const anchor = at(c.anchor), head = at(c.head);
          if (anchor === null || head === null) continue;
          const stamp = (this.stamps.get(c.client_id) ?? 0) + 1;
          this.stamps.set(c.client_id, stamp);
          list.push({ clientId: c.client_id, name: who.name, slot: who.slot, anchor, head, stamp });
        }
        view.dispatch({ effects: setRemoteCursors.of(list) });
        return;
      }
      case "participants": {
        this.participants = new Map(frame.participants.map((p) => [p.client_id, p]));
        const kept = (view.state.field(remoteCursors, false) ?? []).filter((c) => this.participants.has(c.clientId));
        view.dispatch({ effects: setRemoteCursors.of(kept) });
        this.publishOthers();
        return;
      }
      case "saved":
        this.acknowledgeSave(frame);
        this.refreshStatus();
        return;
      case "closed":
        this.refusedSave = frame.reason === "save_refused";
        this.end(frame.reason === "removed" || frame.reason === "save_refused" || frame.reason === "gone" ? frame.reason : "behind");
        return;
    }
  }

  private publishOthers(): void {
    if (this.away) { this.o.onOthers([]); return; }
    const seen = new Set<string>();
    const others: { name: string; slot: number }[] = [];
    for (const p of this.participants.values()) {
      if (p.client_id === this.clientId || seen.has(p.name)) continue;
      seen.add(p.name);
      others.push({ name: p.name, slot: p.slot });
    }
    this.o.onOthers(others);
  }

  // ── what the editor does ─────────────────────────────────────────────────

  private viewUpdated(update: ViewUpdate): void {
    if (this.phase !== "live") return;
    if (composingEnded(update)) { this.settledCount = null; queueMicrotask(() => { this.drain(); this.scheduleSend(); }); }
    else if (this.settledCount === null && update.state.field(composingField, false) === true) {
      this.settledCount = this.engine.unconfirmed(update.startState)?.length ?? 0;
    }
    const typed = update.docChanged && !update.transactions.every((tr) => tr.annotation(Transaction.remote));
    if (typed) {
      this.ownEdits++;
      this.refreshStatus();
      this.scheduleSend();
    }
    if (update.selectionSet || typed) this.scheduleCursor();
  }

  private scheduleSend(delay = this.timing.sendDebounceMs): void {
    if (this.sendTimer || this.phase !== "live" || !this.canEdit) return;
    this.sendTimer = setTimeout(() => { this.sendTimer = null; void this.transmit(); }, delay);
  }

  private async transmit(now = false): Promise<void> {
    if (this.phase !== "live" || this.sending || !this.canEdit) return;
    // (while the room cannot be reached only `reconnect` asks: what is typed is sent once it answers. `now`: the page is being hidden or left)
    if (this.away && !now) return;
    const view = this.view!;
    let pending = this.engine.unconfirmed(view.state);
    // What an IME is still composing is not text yet (the phrase may change or be thrown away): only what was typed before it began
    // goes out, and the rest when the composition ends. Leaving (`now`) sends it as it stands.
    if (pending && !now && this.settledCount !== null) pending = this.settledCount > 0 ? pending.slice(0, this.settledCount) : null;
    if (!pending) return;
    const batch = batchAt(pending);
    const base = this.engine.confirmedVersion(view.state);
    const again = this.lastSent && this.lastSent.base === base && this.lastSent.count === batch.length ? this.lastSent : null;
    if (again && !now && Date.now() - again.at < this.timing.resendMs) {
      // Already sent and the room's copy has not come back yet: give it time before sending again.
      this.scheduleSend(this.timing.resendMs - (Date.now() - again.at));
      return;
    }
    const key = again?.key ?? this.o.transport.newBatchKey();
    // the record on this device first: once the room may hold these, a record without them is behind it (RoomHold.keepNow)
    this.batchOut = true;
    this.hold?.keepNow();
    this.sending = true;
    try {
      await this.o.transport.send(this.o.noteId, this.clientId, base, batch, key, now ? { keepalive: true } : undefined);
      this.lastSent = { base, count: batch.length, key, at: Date.now() };
      this.sendOk = true;
      this.unsent = 0;
      this.updateTrouble();
    } catch (error) {
      this.sending = false;
      const why = this.o.transport.failure(error);
      if (why === "offline") {
        this.sendOk = false;
        this.updateTrouble();
        this.scheduleSend(1000);
      } else {
        // 404: the server no longer shows this person the note (taken off it, or it is in the trash): the same words as a refusal.
        this.end(endFor(why));
      }
      return;
    }
    this.sending = false;
    if (this.phase !== "live") return;
    // Typed more while it was on its way, or the room's copy of this one is still to come.
    if (this.engine.unconfirmed(view.state)) this.scheduleSend();
  }

  private scheduleCursor(): void {
    if (this.cursorTimer || this.phase !== "live") return;
    this.cursorTimer = setTimeout(() => { this.cursorTimer = null; void this.sendCursor(); }, this.timing.cursorMs);
  }

  private async sendCursor(): Promise<void> {
    const view = this.view;
    if (!view || this.phase !== "live") return;
    // Positions are told in the text the room has: nothing of this editor's may be waiting, and no composition under way.
    if (this.engine.unconfirmed(view.state) || this.composing()) { this.cursorWaiting = true; return; }
    this.cursorWaiting = false;
    const { anchor, head } = view.state.selection.main;
    const version = this.engine.confirmedVersion(view.state);
    const last = this.lastCursor;
    if (last && last.version === version && last.anchor === anchor && last.head === head) return;
    this.lastCursor = { version, anchor, head };
    try { await this.o.transport.cursor(this.o.noteId, this.clientId, version, anchor, head); } catch { /* a caret is a hint, never an edit */ }
  }

  // ── saved or not ─────────────────────────────────────────────────────────

  /**
   * The one rule for what this page may take as saved: only what the room has said the note holds. The text the editor shows
   * is the room's, which holds everyone's typing before any save has written it, this editor's or not, and joining hands over
   * that text without saying how much of it is stored. A page that took it for saved would use it as the base of its next
   * save; merged against a note that does not have those words yet, they are put in as this person's, and the room stores them
   * too: twice. So "saved", and leaving the room with the text as the note's own, wait until the note holds all of it.
   * Signing out or reloading takes no text along as saved: it waits for this person's own words only (`ownStored`), or
   * someone who goes on typing would hold them here.
   */
  private noteHolds(version: number): boolean { return this.savedVersion >= version; }

  /** Nothing this person typed is still only in the editor or the room. */
  private ownStored(view: EditorView): boolean {
    return !this.engine.unconfirmed(view.state) && !this.recovery?.pending.some((edit) => edit.own && !this.noteHolds(edit.version));
  }

  private acknowledgeSave({ version, start }: Extract<CollabFrame, { kind: "saved" }>): void {
    if (version <= this.savedVersion) return;
    this.savedVersion = version;
    const recovery = this.recovery;
    if (recovery) {
      const first = recovery.pending.findIndex(edit => edit.version > version);
      if (first < 0) this.recovery = null;
      else for (const edit of recovery.pending.splice(0, first)) recovery.base = edit.changes.apply(recovery.base);
    }
    // (what is left of the recovery starts at that version's text)
    if (start) this.typing?.window.saved(version, (this.recovery?.base ?? this.synced).toString());
  }

  /** What this editor has that the room has not said it stored; null when nothing (lib/data/roomLeave.ts). */
  private leftover(): RoomLeft | null {
    return this.engine.unconfirmed(this.view!.state) || this.recovery ? this.record() : null;
  }

  /** The text before the first change of this editor's own that is not stored: what its own words were typed onto. */
  private ownBase(): string {
    let text = this.recovery?.base ?? this.synced;
    for (const edit of this.recovery?.pending ?? []) {
      if (edit.own) return text.toString();
      text = edit.changes.apply(text);
    }
    return this.synced.toString();
  }

  private record(): RoomLeft {
    const view = this.view!;
    const pending = this.engine.unconfirmed(view.state);
    const text = view.state.doc.toString();
    return {
      noteId: this.o.noteId, clientId: this.clientId, version: this.engine.confirmedVersion(view.state),
      own: !!pending || !!this.recovery?.pending.some((e) => e.own),
      others: (this.recovery?.pending ?? []).reduce((upTo, e, i) => (e.own ? upTo : i + 1), 0),
      base: (this.recovery?.base ?? this.synced).toString(), steps: this.recovery?.pending.map((e) => e.changes.toJSON()) ?? [],
      pending: [...pending ?? []], end: text, since: null, text, graph: this.engine.leaveGraph(view.state),
      ...this.recordedAs(pending ?? []),
      ...(this.ownCopy ? { ownCopy: { mayBeInRoom: (!!pending && this.batchOut) || !!this.recovery?.pending.length } } : {}),
    };
  }

  private recordedAs(pending: readonly unknown[]): Pick<RoomLeft, "typing"> {
    if (!this.typing) return {};
    const { window, epoch, born } = this.typing;
    const snapshot = window.snapshot(pending as readonly LiveEdit[]);
    if (!snapshot) return {};
    const days: Record<string, string> = { ...born };
    // (a writer the join did not name came after this one, so it was made no earlier)
    for (const { id } of [...snapshot.edits, ...pending as readonly LiveEdit[]]) days[id.slice(0, id.lastIndexOf(":"))] ??= born[this.clientId]!;
    return { typing: { epoch, ...snapshot, born: days } };
  }

  /** `leftover`, and the words the join brought that the note was never said to hold: this page shows them too. */
  private atEnd(): RoomLeft | null {
    return this.leftover() ?? (this.typing && !this.noteHolds(this.engine.confirmedVersion(this.view!.state)) ? this.record() : null);
  }

  private release(stored: boolean, left: RoomLeft | null = null): void {
    this.hold?.release({ stored, left, base: this.ownBase(), ...(left?.typing && !this.refusedSave ? { carry: true } : {}) });
    for (const wake of this.storedWaiters.splice(0)) wake(stored);
  }

  /** unsaved: something of this editor's is not in the room yet. saving: the room has all the editor shows, the note does not. queued: either, and
   *  the room cannot be reached. saved: the note has it. */
  private refreshStatus(): void {
    if (this.phase !== "live") return;
    const view = this.view;
    if (!view || !this.hold) return;
    const unsent = !!this.engine.unconfirmed(view.state);
    const status = !unsent && this.noteHolds(this.engine.confirmedVersion(view.state)) ? "saved" : this.away ? "queued" : unsent ? "unsaved" : "saving";
    this.hold.status(status);
    const all = status === "saved" && !this.recovery;
    this.hold.keep(all ? null : () => (this.phase === "live" ? this.leftover() : null));
    for (const ask of [...this.ownWaiters]) ask();
  }

  private untilStored(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); this.ownWaiters.delete(ask); resolve(ok); } };
      const ask = () => { if (this.view && this.phase === "live" && this.ownStored(this.view)) finish(true); };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.ownWaiters.add(ask);
      this.storedWaiters.push(finish); // the session may end or be left while this waits
      void this.transmit(true).then(() => this.refreshStatus());
    });
  }

  // ── trouble ──────────────────────────────────────────────────────────────

  /** No room for troubleMs in a row: asked for again (`reconnect`), or, where the engine or this page cannot wait, the session ends and
   *  the text goes back to ordinary saving, which can queue it offline. */
  private updateTrouble(): void {
    if (this.phase !== "live") return;
    if (this.streamOk && this.sendOk) {
      if (this.troubleTimer) { clearTimeout(this.troubleTimer); this.troubleTimer = null; }
      // (what was typed while away waits for this: the stream may come back by itself, with no `reconnect` to send it)
      // The stream's silence is counted from here (`watch`).
      if (this.away) { this.away = false; this.lastFrameAt = Date.now(); this.publishOthers(); this.refreshStatus(); this.scheduleSend(); }
    } else if (!this.troubleTimer) {
      this.troubleTimer = setTimeout(() => {
        this.troubleTimer = null;
        // (a device with its own copy of the note writes what is typed there, which only ordinary saving does)
        if (!this.engine.staysThroughBreaks || this.ownCopy) { this.end("connection"); return; }
        void this.reconnect();
      }, this.timing.troubleMs);
    }
  }

  /** Whether the room still has this editor. While the server cannot be reached nothing changes: what is typed waits in the editor and in
   *  the record on this device. A server that answers and no longer has it ends the session; one that does gets a new stream. */
  private async reconnect(): Promise<void> {
    if (!this.away) {
      this.away = true;
      this.view?.dispatch({ effects: setRemoteCursors.of([]) });
      this.publishOthers();
      this.refreshStatus();
    }
    try {
      await this.o.transport.here(this.o.noteId, this.clientId);
    } catch (error) {
      if (this.phase !== "live") return;
      const why = this.o.transport.failure(error);
      if (why !== "offline") this.end(endFor(why));
      else this.updateTrouble();
      return;
    }
    if (this.phase !== "live") return;
    // (sends that keep failing while this is answered: waiting longer brings nothing)
    if (!this.sendOk && this.unsent++ >= FRUITLESS_TRIES) { this.end("connection"); return; }
    this.sendOk = true;
    if (!this.streamOk && !this.reopenStream()) return;
    this.updateTrouble();
    this.scheduleSend();
  }

  /** A new stream in place of one that broke or went silent. False: none has brought anything in too long, and the session has ended. */
  private reopenStream(): boolean {
    if (this.engine.staysThroughBreaks && this.reopened++ >= FRUITLESS_TRIES) { this.end("connection"); return false; }
    this.openStream(this.engine.confirmedVersion(this.view!.state));
    this.lastFrameAt = Date.now();
    return true;
  }

  /** A stream that has said nothing for silenceMs is dead even if the browser does not know: open it again. One known to be down is
   *  `updateTrouble`'s, however long the break: it says nothing of a server that answers. */
  private watch(): void {
    this.watchdog = setTimeout(() => {
      if (this.phase !== "live") return;
      if (this.streamOk && !this.away && Date.now() - this.lastFrameAt > this.timing.silenceMs) {
        this.streamOk = false;
        this.updateTrouble();
        if (!this.reopenStream()) return;
      }
      this.watch();
    }, Math.min(15_000, this.timing.silenceMs));
  }

  // ── ending ───────────────────────────────────────────────────────────────

  private quiet(): void {
    for (const t of [this.sendTimer, this.cursorTimer, this.troubleTimer, this.watchdog]) if (t) clearTimeout(t);
    this.sendTimer = this.cursorTimer = this.troubleTimer = this.watchdog = null;
  }

  /** The room cannot go on for this editor. The text stays in the editor and goes back to ordinary saving and merging. */
  private end(reason: Exclude<EndReason, "left">): void {
    if (this.phase === "over") return;
    // (read while the editor still has the room's state)
    const left = this.phase === "live" ? this.atEnd() : this.leftAtStop;
    this.phase = "over";
    this.quiet();
    this.closeStream?.();
    this.closeStream = null;
    this.o.host.attach(null);
    this.release(false, left);
    this.o.transport.leave(this.o.noteId, this.clientId);
    this.o.onOthers([]);
    this.o.onEnd(reason, !this.ownCopy);
  }

  /** After stop(): give the room what was typed last, wait until it says it stored it, then leave. If it cannot, the text is saved the ordinary way. */
  private async handoff(last: { base: number; changes: unknown[] } | null): Promise<void> {
    const t = this.o.transport;
    // Frames the editor had not taken yet (an IME was composing) may carry its own confirmation.
    for (const frame of this.queue.splice(0)) this.handoffFrame(frame);
    if (this.phase !== "handoff") return;
    // (a change that does not say what it was made on is placed by what came before it in its request: not split, a list too long is refused
    // and its words saved the ordinary way)
    const perRequest = this.engine.splits ? TYPING_MAX_UPDATES : last?.changes.length ?? 0;
    let base = last?.base ?? 0;
    for (let from = 0; last && from < last.changes.length; from += perRequest) {
      let reached = false;
      const key = t.newBatchKey();
      for (let attempt = 0; attempt <= SEND_RETRY_MS.length && !reached; attempt++) {
        if (this.phase !== "handoff") return;
        try {
          // A delayed echo may cover only an earlier batch. Wait for the version containing the whole final submission.
          const result = await t.send(this.o.noteId, this.clientId, base, batchAt(last.changes, from, perRequest), key, { keepalive: true });
          // (the room may not keep its updates since `last.base` until the last request)
          base = result.version;
          this.leavingVersion = Math.max(this.leavingVersion, result.version);
          reached = true;
        }
        catch (error) {
          if (t.failure(error) !== "offline" || attempt === SEND_RETRY_MS.length) break;
          await new Promise((r) => setTimeout(r, SEND_RETRY_MS[attempt]));
        }
      }
      if (!reached) { this.finishHandoff(false); return; }
      if (this.phase !== "handoff") return;
    }
    if (this.noteHolds(this.leavingVersion)) { this.finishHandoff(true); return; }
    const stored = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { this.ownThenWait = null; resolve(false); }, this.timing.settleMs);
      this.ownThenWait = () => { clearTimeout(timer); resolve(true); };
    });
    this.finishHandoff(stored);
  }

  private handoffFrame(frame: CollabFrame): void {
    if (frame.kind === "saved") {
      this.acknowledgeSave(frame);
    } else if (frame.kind === "closed") {
      this.refusedSave = frame.reason === "save_refused";
      this.finishHandoff(false);
      return;
    }
    if (this.ownThenWait && this.noteHolds(this.leavingVersion)) { const wake = this.ownThenWait; this.ownThenWait = null; wake(); }
  }

  private finishHandoff(stored: boolean): void {
    if (this.phase === "over") return;
    this.phase = "over";
    this.closeStream?.();
    this.closeStream = null;
    this.o.transport.leave(this.o.noteId, this.clientId);
    this.release(stored, stored ? null : this.leftAtStop);
    this.o.onOthers([]);
    this.o.onEnd("left", false);
  }
}

/** Replace only the span that differs between two texts (the caret and the scroll stay), as a change that is not the person typing. */
function replaceDifference(view: EditorView, from: string, to: string): void {
  view.dispatch({
    changes: changedSpan(from, to),
    annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
  });
}
