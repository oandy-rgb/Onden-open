// The saving half of an ink surface — shared by every host that keeps a drawing in a note's attribute
// (the content tab's handwriting page and PDF in OverviewEditor, the 「手寫」 tab's pane, a whiteboard's pen layer in
// CanvasInkLayer): remember which drawing the next save is made from, and move that forward only as the server answers.
//
// A save names the drawing it was made from (its base): the server merges it into what another device stored meanwhile
// (@onden/markdown/ink mergeInk), and the app sends only what changed against that base (lib/data/patchedBody). So the
// base has to be a drawing the server holds, and the merge has to read "in the base, not in the save" only for what the
// person really removed:
//
//   • Normally the base is the text the server answered with for the last save it accepted. When that answer holds another
//     device's strokes the surface does not show, the save is first merged here the way the server would merge it (the
//     surface's last saved drawing is the merge base, the server's answer the other side), so it carries those strokes
//     and its patch is made against text the server has: a save never reads them as deleted, and never needs a second
//     request with the whole value. When that merge would drop something the save holds (both changed the same item and
//     the other side sorts later), the save is sent as it is with the surface's last saved drawing as its base instead,
//     and the server's merge keeps the dropped version with its conflict record.
//   • A save made while an earlier one is still unanswered is made from that earlier drawing (a stroke drawn then undone
//     before the answer must read as removed).
//   • A save only the offline queue holds (lib/data/inkWriter InkSaveResult `queued`) is not what the server holds: the
//     base stays at the last text the server answered with until the queue reports what the server did with it. The
//     saves after it are made from it like from an unanswered one (the queue sends them in order, after it).
//   • If that earlier save is then refused — when it was sent, or when the queue sent it — or its local copy failed, the
//     later one was made from a drawing the server never had: when it is accepted, the strokes only the refused one held
//     would read as deleted. The queue sends such a later save with the refused one's own base instead (writeRecovery.ts
//     withoutRefusedBase), and the saver checks what the server answered: unless that already holds the surface's
//     drawing, it sends the drawing once more, now made from what the server does hold, so they come back (they are
//     still on screen).
//   • From the first refused save on, what each save changed (draw, erase, undo of an erase, removal) is kept as a change
//     from the drawing it was made from to the drawing it held. A save made from what the server holds applies those
//     changes again, in order, over the server's text, each against its own base: a change the server never saw reads as the
//     person's, and one it did see and the person has since taken back (an undo of an erase) reads as taken back, not as the
//     other side's.
//     Refused changes that follow each other are one change, so a long run of refusals keeps the list short. Before the surface
//     has a text from the server (it just loaded, or only the offline queue holds the drawing) nothing is applied again.

import { useCallback, useRef } from "react";
import { onAppResume } from "../appResume";
import { decodeInk, inkHasContent, mergeInk, encodeInk, type InkDocument } from "@onden/markdown/ink";
import { mergeDropsSent, saveInk, keepUnsentInk, type InkSaveBase, type InkSaveDoc, type InkSaveOptions, type InkSaveResult, type KeptWrite } from "../data";

type InkSend = (nodeId: string, doc: InkSaveBase, base: InkSaveBase | null | undefined, options?: InkSaveOptions) => Promise<InkSaveResult>;
/** How a save ended, once the server (or the queue's later send) said so. */
type InkSaveEnd = Exclude<InkSaveResult, { status: "queued" }>;

/** Keeps a drawing that is not sent yet on this device (lib/data keepUnsentInk); injectable for tests. */
type InkKeep = (nodeId: string, doc: InkSaveBase, base: InkSaveBase | null | undefined, options: { attr?: InkSaveOptions["attr"]; into?: KeptWrite; holdOnly?: boolean }) => { kept: KeptWrite | null; written: Promise<boolean> };

/** A kept row no save has taken this long after its last addition, with no pointer pressed, is let go: the strokes were
 *  taken back before the surface's pause (a stroke drawn and undone), so no save will carry them. Longer than any surface's
 *  pause. While a pointer is pressed the wait starts over: surfaces hold their save until the pen is lifted
 *  (lib/ink/pageSession), so a long next stroke is not a stroke taken back. */
const KEPT_UNCLAIMED_MS = 5_000;
/** A kept row holds at most this much (characters of the drawing of added strokes): past it the row is sealed and the next
 *  strokes start a row of their own, so what one pen-up writes — and the local journal holds per record — stays bounded
 *  however long one writes without the surface's pause. About 15–60 strokes. */
const KEPT_ROW_MAX_CHARS = 32_000;

/** A note's strokes added since its last save, kept on this device from pen-up (docs/architecture/note-writes.md
 *  「筆跡：抬筆就記下」): `added`, a drawing holding only them, as text; `row`, the queue row it is written to (under the key
 *  the save will use); one write at a time (`dirty`: more came while one was in flight). A save takes it. */
type Keeping = { added: string; row: KeptWrite | null; busy: boolean; dirty: boolean; unclaimed: ReturnType<typeof setTimeout> | null;
  /** Full rows from earlier in this change (KEPT_ROW_MAX_CHARS); they go once the save that carries their strokes has an outcome. */
  sealed: KeptWrite[] };

type Sent = {
  doc: InkSaveDoc;
  /** the unanswered save this one was made from; 0 = what the server holds */
  madeFrom: number;
  /** what went out is `doc` merged with the server's strokes, not `doc` itself */
  merged: boolean;
  /** the `unsent` changes this save applied again (made from what the server holds only) */
  replayed: Change[];
};
/** What a save changed: the drawing it was made from and the drawing it held, as text. */
/** `applied`: the server accepted the save. A change is a new object whenever it grows (never edited in place), so a save that
 *  applied it again removes exactly what it applied. */
type Change = { from: string; to: string; applied: boolean };
type NodeState = {
  /** What the server holds, as far as this saver knows: what the surface loaded, then the text of each synced save's
   *  answer. A save only the offline queue holds never moves it. */
  server: InkSaveBase | null | undefined;
  /** The surface's own drawing at the last save the server accepted (or when it loaded). It differs from `server` when the
   *  server's answer holds strokes the surface does not show: another device's, or ones a refused save never delivered. */
  own: InkSaveBase | null | undefined;
  /** What saves changed since the first refused one, oldest first (accepted ones too: an accepted undo of a refused draw has to
   *  be applied after it). Refused changes that follow each other are joined into one.
   *  Dropped when a save that applied them again is accepted,
   *  or when the surface loads a drawing. */
  unsent: Change[];
  /** Every save sent since the last quiet moment (none pending or queued), by number. */
  sent: Map<number, Sent>;
  /** The newest of them: the drawing the surface shows. */
  latest: number;
  /** Sent, no answer yet. */
  pending: Set<number>;
  /** Only the offline queue holds them: the server has not answered yet (it does when this tab's queue sends them). */
  queued: Set<number>;
  refused: Set<number>;
  /** An accepted save was made from a refused one: the server may lack strokes the surface shows. */
  damaged: boolean;
};

export class InkSaver {
  private seq = 0;
  private readonly nodes = new Map<string, NodeState>();
  private readonly keeping = new Map<string, Keeping>();
  private readonly loading = new Set<string>();
  /** Saves made and not sent yet (`later`), by note. */
  private readonly waiting = new Map<string, number>();
  /** The drawing the surface last left with before its first load answered, as text (saveBeforeLoad). */
  private readonly leftWith = new Map<string, string>();
  /** Pointers pressed on the page while a kept row waits for its save (KEPT_UNCLAIMED_MS). */
  private readonly pressed = new Set<number>();
  private unwatchPointers: (() => void) | null = null;

  /** `attr` is the attribute the surface keeps its drawing in (default `ink_data`; `note_ink` for the 手寫 tab); `send` and
   *  `keepWrite` are injectable for tests. */
  constructor(
    private readonly attr?: InkSaveOptions["attr"],
    private readonly send: InkSend = saveInk,
    private readonly keepWrite: InkKeep = keepUnsentInk,
    /** The server's answer to a save holds strokes the surface does not show (another device's): its text. The surface
     *  puts them on screen through `takeRemote`, or asks the server again first. */
    private readonly remote?: (nodeId: string, stored: string) => void,
  ) {}

  /** Strokes or shapes just finished (pen-up), as a drawing that holds only them (`added`, in the surface's own format:
   *  lib/ink/additions). From this call on they are on this device until a save carries them: written into the note's kept
   *  row — under the key its save will use — as a save made from nothing (the server adds them to whatever it holds and
   *  takes nothing away). The work is the size of what was added since the last save, never of the whole drawing; the whole
   *  drawing is encoded only by the save, at the surface's pause, as before. If the page dies first, the next page sends the
   *  row; if a save also left the page (a keepalive save on the way out), it is the same key and the server applies it once. */
  keepAdded(nodeId: string, added: InkSaveDoc): void {
    const text = encodeInk(added);
    let keeping = this.keeping.get(nodeId);
    if (!keeping) { keeping = { added: text, row: null, busy: false, dirty: true, unclaimed: null, sealed: [] }; this.keeping.set(nodeId, keeping); }
    else if (keeping.row && !keeping.busy && keeping.added.length + text.length > KEPT_ROW_MAX_CHARS) {
      // Full: this row keeps what it has (it is durable: nothing is in flight); the new strokes start the next one.
      keeping.sealed.push(keeping.row);
      keeping.row = null;
      keeping.added = text;
      keeping.dirty = true;
    } else { keeping.added = mergeInk("", keeping.added, text).value; keeping.dirty = true; }
    const mine = keeping;
    if (mine.unclaimed) clearTimeout(mine.unclaimed);
    this.watchPointers();
    const letGo = () => {
      if (this.keeping.get(nodeId) !== mine) return;
      if (this.loading.has(nodeId)) { mine.unclaimed = setTimeout(letGo, KEPT_UNCLAIMED_MS); return; }
      if (this.pressed.size > 0) { mine.unclaimed = setTimeout(letGo, KEPT_UNCLAIMED_MS); return; }
      this.discardKept(nodeId);
    };
    mine.unclaimed = setTimeout(letGo, KEPT_UNCLAIMED_MS);
    if (!mine.busy) this.writeKept(nodeId, mine);
    // A write into the row is on its way, and this one waits for it: the strokes are copied now all the same, before this
    // handler returns (KeptWrite.hold), so a page that ends before the row is written leaves them on the device.
    else if (mine.row) this.keepWrite(nodeId, mine.added, null, { ...(this.attr ? { attr: this.attr } : {}), into: mine.row, holdOnly: true });
  }

  /** Counts pressed pointers while any kept row waits; capture phase, so a surface that stops the event still counts. A
   *  release the page never sees (the pointer let go in another frame or window, or while the page was away) must not hold
   *  a row forever: losing capture forgets that pointer, and coming back to the page (focus, the tab shown again) forgets
   *  them all, since no press outlives the page losing focus. */
  private watchPointers(): void {
    if (this.unwatchPointers || typeof document === "undefined") return;
    const down = (e: PointerEvent) => { this.pressed.add(e.pointerId); };
    const up = (e: PointerEvent) => { this.pressed.delete(e.pointerId); };
    const pointerEvents = ["pointerup", "pointercancel", "lostpointercapture"] as const;
    document.addEventListener("pointerdown", down, true);
    for (const type of pointerEvents) document.addEventListener(type, up, true);
    const stopResume = onAppResume(() => { this.pressed.clear(); }, ["visible", "focus"]);
    this.unwatchPointers = () => {
      document.removeEventListener("pointerdown", down, true);
      for (const type of pointerEvents) document.removeEventListener(type, up, true);
      stopResume();
      this.pressed.clear();
      this.unwatchPointers = null;
    };
  }

  private writeKept(nodeId: string, keeping: Keeping): void {
    keeping.busy = true;
    keeping.dirty = false;
    const { kept, written } = this.keepWrite(nodeId, keeping.added, null, { ...(this.attr ? { attr: this.attr } : {}), ...(keeping.row ? { into: keeping.row } : {}) });
    keeping.row ??= kept;
    void written.then(() => {
      keeping.busy = false;
      // More strokes came while that write was on its way, and no save took the row meanwhile: write them in too.
      if (keeping.dirty && this.keeping.get(nodeId) === keeping) this.writeKept(nodeId, keeping);
    });
  }

  /** The kept row a save now carries (its request becomes the save's, under the same key), and the change's sealed rows
   *  (removed once that save has an outcome). Strokes after this start a row of their own. */
  private takeKept(nodeId: string): { row: KeptWrite | null; sealed: KeptWrite[] } {
    const keeping = this.keeping.get(nodeId);
    if (!keeping) return { row: null, sealed: [] };
    this.keeping.delete(nodeId);
    if (keeping.unclaimed) clearTimeout(keeping.unclaimed);
    if (this.keeping.size === 0) this.unwatchPointers?.();
    return { row: keeping.row, sealed: keeping.sealed };
  }

  private state(nodeId: string): NodeState {
    let state = this.nodes.get(nodeId);
    if (!state) {
      // Nothing loaded for this note: a save has no base, and the server stores it as sent.
      state = { server: undefined, own: undefined, unsent: [], sent: new Map(), latest: 0, pending: new Set(), queued: new Set(), refused: new Set(), damaged: false };
      this.nodes.set(nodeId, state);
    }
    return state;
  }

  /** What a surface loaded (a note opened, a version restored): the base of its next save (null: the note had no drawing). */
  rebase(nodeId: string, doc: InkSaveBase | null, discardAdded = false): void {
    const state = this.state(nodeId);
    if (discardAdded) {
      this.discardKept(nodeId);
    }
    this.leftWith.delete(nodeId);
    state.server = state.own = doc;
    state.unsent = [];
    // Saves answered from now on were made before this: they say nothing about what the surface holds.
    state.sent.clear();
    state.queued.clear();
    state.refused.clear();
    state.latest = 0;
    state.damaged = false;
  }

  /** What the surface has shown and saved, when nothing of it is in flight, queued, refused or unsent: the text the server last
   *  agreed with (null: no drawing). Undefined while anything is unsettled. */
  settledInk(nodeId: string): string | null | undefined {
    const state = this.nodes.get(nodeId);
    if (!state || this.waiting.has(nodeId) || state.own === undefined || state.pending.size || state.queued.size || state.unsent.length || state.damaged || state.refused.size) return undefined;
    return state.own === null ? null : inkText(state.own);
  }

  /** The server holds `stored` (null: no drawing), another device's strokes among it (a sync delta, or the answer to a save).
   *  `show` puts it on screen and says whether it did; only then is it the base of the next save, so a save never reads
   *  strokes the surface has not shown as deleted. Nothing happens while anything is unsettled: the next save merges as it
   *  always did. */
  takeRemote(nodeId: string, stored: string | null, show: (stored: string | null) => boolean): boolean {
    if (this.settledInk(nodeId) === undefined || !show(stored)) return false;
    const state = this.nodes.get(nodeId)!;
    state.server = state.own = stored;
    return true;
  }

  /** Save the surface's drawing (it arrives settled: the surface waited for its pause), made under the note's kept row
   *  when strokes were kept since the last save. */
  save(nodeId: string, next: InkSaveDoc, options?: InkSaveOptions): void {
    this.later(nodeId).send(next, options);
  }

  /** A save made now that goes out later, for a caller with something to ask first; call exactly one of the two. The strokes
   *  kept so far are this save's from now on (they stay on the device however long it waits, and strokes after this keep their
   *  own row), and until then nothing is settled (`takeRemote`): what is taken now, the drawing waiting to go would read as
   *  removed. `drop`: it is not going out. */
  later(nodeId: string): { send(next: InkSaveDoc, options?: InkSaveOptions): void; drop(): void } {
    const kept = this.takeKept(nodeId);
    this.waiting.set(nodeId, (this.waiting.get(nodeId) ?? 0) + 1);
    const done = () => {
      const left = this.waiting.get(nodeId)! - 1;
      if (left) this.waiting.set(nodeId, left); else this.waiting.delete(nodeId);
    };
    return {
      send: (next, options) => { done(); this.sendNow(nodeId, next, options, kept.row, kept.sealed); },
      drop: () => { done(); dropRows(kept); },
    };
  }

  saveWithBase(nodeId: string, next: InkSaveDoc, base: InkSaveBase | null, options?: InkSaveOptions): void {
    const { row, sealed } = this.takeKept(nodeId);
    this.sendNow(nodeId, next, options, row, sealed, base);
  }

  /** The surface leaves with `current` before its first load has answered: added to whatever the server holds. A page can
   *  leave more than once (hidden, then closed), and an untouched board has nothing to say: neither is sent. While strokes are
   *  kept, the drawing always goes, an empty one too: it is made under their row's key and replaces it, so a stroke undone
   *  before leaving is gone even when the page ends at once (removing the row takes longer than the page may have). */
  saveBeforeLoad(nodeId: string, current: InkDocument, options?: InkSaveOptions): void {
    const text = encodeInk(current);
    if (!this.keeping.has(nodeId) && (!inkHasContent(current) || this.leftWith.get(nodeId) === text)) return;
    this.leftWith.set(nodeId, text);
    this.saveWithBase(nodeId, current, null, options);
  }

  private discardKept(nodeId: string): void {
    dropRows(this.takeKept(nodeId));
  }

  setLoading(nodeId: string, loading: boolean): void {
    if (loading) this.loading.add(nodeId); else this.loading.delete(nodeId);
  }

  /** Send only pen-up additions when the surface leaves before its whole drawing has loaded. */
  flushAdded(nodeId: string, options?: InkSaveOptions): void {
    const keeping = this.keeping.get(nodeId);
    if (!keeping) return;
    const added = keeping.added;
    const { row, sealed } = this.takeKept(nodeId);
    const decoded = decodeInk(added);
    if (decoded.kind === "page") this.sendNow(nodeId, decoded.doc, options, row, sealed, null);
  }

  /** `kept`: the change's kept row this save is made under (none for the re-save after a refusal: a drawing waiting
   *  meanwhile keeps its own). */
  private sendNow(nodeId: string, next: InkSaveDoc, options: InkSaveOptions | undefined, kept: KeptWrite | null, sealed: KeptWrite[] = [], forcedBase?: InkSaveBase | null): void {
    const state = this.state(nodeId);
    // Unanswered saves (sent, or held by the queue): this one is made from the newest of them, else from what the server holds.
    const from = state.pending.size > 0 || state.queued.size > 0 ? state.latest : 0;
    const { value, base, merged, replayed } = forcedBase !== undefined
      ? { value: next, base: forcedBase, merged: false, replayed: [] as Change[] }
      : from ? { value: next, base: state.sent.get(from)!.doc, merged: false, replayed: [] } : this.fromServer(state, next);
    const seq = ++this.seq;
    state.pending.add(seq);
    state.sent.set(seq, { doc: next, madeFrom: from, merged, replayed });
    state.latest = seq;
    const sent = this.send(nodeId, value, base, { ...options, ...(this.attr ? { attr: this.attr } : {}), ...(kept ? { kept } : {}) });
    // Sealed rows go once the save that carries their strokes has an outcome; one nobody could keep leaves them, the only durable copy.
    void Promise.resolve(sent).then((outcome) => {
      this.answered(nodeId, state, seq, outcome);
      for (const row of sealed) if (outcome.status === "storageFailed") row.release(); else void row.drop();
    });
  }

  /** The value and base of a save made from what the server holds: `next` as it is, or — when the server's text holds
   *  strokes the surface does not show, or refused saves changed something the server lacks — `next` merged into the server's
   *  text the way the server merges, so the save never reads those strokes as deleted and its patch is made against text the
   *  server has. */
  private fromServer(state: NodeState, next: InkSaveDoc): { value: InkSaveBase; base: InkSaveBase | null | undefined; merged: boolean; replayed: Change[] } {
    const { own, server, unsent } = state;
    // A surface may draw before its first load answers.  An absent base must
    // still use the additive empty-document contract; leaving it undefined
    // makes the writer treat the value as a full replacement.
    if (typeof server !== "string") return { value: next, base: server ?? null, merged: false, replayed: [] };
    const nextText = encodeInk(next);
    if (unsent.length > 0) {
      // Each step checked (PR #1783 round 4): a step that leaves out this surface's version of something another device
      // changed too means that version would exist nowhere — so the surface's drawing goes instead, with the base the
      // chain started from, and the server merges it and keeps it with the conflict record (`submitted_value_ref`).
      let value = server, lost = false;
      for (const change of unsent) {
        const step = mergeInk(change.from, value, change.to);
        lost ||= mergeDropsSent(step, change.to);
        value = step.value;
      }
      const last = unsent[unsent.length - 1]!.to;
      if (last !== nextText) {
        const step = mergeInk(last, value, nextText);
        lost ||= mergeDropsSent(step, nextText);
        value = step.value;
      }
      if (lost) return { value: next, base: unsent[0]!.from, merged: false, replayed: [...unsent] };
      return { value, base: server, merged: true, replayed: [...unsent] };
    }
    if (own === server) return { value: next, base: server, merged: false, replayed: [] };
    const ownText = inkText(own);
    if (ownText === server) return { value: next, base: server, merged: false, replayed: [] };
    const merge = mergeInk(ownText, server, nextText);
    // The merge dropped something this save holds (the other side's version of an item both changed sorts later): that
    // version exists nowhere else, so it is not sent as a merge nobody sees. The original goes with its true base and the
    // server merges it the same way and keeps it with the conflict record (attributeWrites `submitted_value_ref`).
    // `own ?? null`: a surface that loaded nothing still sends a base ("" = none), so the server merges instead of overwriting.
    if (mergeDropsSent(merge, nextText)) return { value: next, base: own ?? null, merged: false, replayed: [] };
    return { value: merge.value, base: server, merged: true, replayed: [] };
  }

  /** A save's change, from the drawing it was made from (the one before it, else the last change's, else the surface's own). */
  private keepChange(state: NodeState, mine: Sent, applied: boolean): void {
    const last = state.unsent[state.unsent.length - 1];
    const from = mine.madeFrom !== 0 ? inkText(state.sent.get(mine.madeFrom)?.doc) : last ? last.to : inkText(state.own);
    const to = encodeInk(mine.doc);
    if (from === to) return;
    // Two changes the server never took, one after the other, are one change: keeps the list short while saves go on being
    // refused. A taken change is never joined with a refused one (an erase taken, its undo refused: two steps).
    if (last && !last.applied && !applied && last.to === from) {
      state.unsent.pop();
      if (last.from !== to) state.unsent.push({ from: last.from, to, applied });
    } else state.unsent.push({ from, to, applied });
  }

  private madeFromRefused(state: NodeState, seq: number): boolean {
    for (let from = state.sent.get(seq)?.madeFrom ?? 0; from !== 0; from = state.sent.get(from)?.madeFrom ?? 0) if (state.refused.has(from)) return true;
    return false;
  }

  private answered(nodeId: string, state: NodeState, seq: number, result: InkSaveResult): void {
    state.pending.delete(seq);
    if (!state.sent.has(seq)) return; // the surface was rebased meanwhile: what it loaded is the base now
    if (result.status !== "queued") return this.ended(nodeId, state, seq, result);
    // Only the queue holds it: nothing moves until the queue says what the server did with it.
    state.queued.add(seq);
    void result.later.then((end) => { if (state.queued.delete(seq)) this.ended(nodeId, state, seq, end); });
  }

  private ended(nodeId: string, state: NodeState, seq: number, end: InkSaveEnd): void {
    const mine = state.sent.get(seq);
    if (!mine) return;
    // The server answered this save, so the queue had nothing older of this tab's left to send: a queued save made
    // before it whose answer never came here (another tab's queue sent it) waits for nothing any more.
    if (end.status !== "storageFailed") for (const older of state.queued) if (older < seq) state.queued.delete(older);
    if (end.status === "synced") {
      if (this.madeFromRefused(state, seq)) state.damaged = true;
      if (mine.replayed.length > 0) state.unsent = state.unsent.filter((change) => !mine.replayed.includes(change));
      else if (mine.madeFrom === 0) state.unsent = []; // sent whole (the server had no text to merge into yet): nothing is left to send again
      else if (state.unsent.length > 0) this.keepChange(state, mine, true);
      state.server = end.stored;
      // The surface's drawing at this save — unless the server's answer lacks strokes the surface still shows
      // (the save was made from a refused one): `own` stays where the server last agreed with it, and the save below
      // merges the surface's drawing into the server's text.
      if (!state.damaged) state.own = !mine.merged && end.sent === end.stored ? end.stored : mine.merged ? encodeInk(mine.doc) : end.sent;
    } else {
      // Refused, or not kept at all (`storageFailed`): the server never had it.
      state.refused.add(seq);
      this.keepChange(state, mine, false);
    }
    if (state.pending.size > 0 || state.queued.size > 0) return;
    const again = state.damaged ? state.sent.get(state.latest) : undefined;
    state.damaged = false;
    this.settle(state);
    // Made from what the server holds now (nothing is pending, so `server` is the base).
    if (again) this.sendAgain(nodeId, state, again.doc);
    // The answer holds strokes the surface does not show (another device's): show them now, not at the next reopen.
    else if (end.status === "synced" && typeof state.server === "string" && state.server !== inkText(state.own)) this.remote?.(nodeId, state.server);
  }

  /** The surface's drawing once more after a save made from a refused one was accepted — unless the server's answer
   *  already holds it (the queue sent that save with the refused one's own base): then there is nothing to send, and the
   *  server and the surface agree again. */
  private sendAgain(nodeId: string, state: NodeState, doc: InkSaveDoc): void {
    const { value, merged } = this.fromServer(state, doc);
    if (merged && typeof state.server === "string" && inkText(value) === state.server) {
      state.unsent = [];
      state.own = encodeInk(doc);
      return;
    }
    this.sendNow(nodeId, doc, undefined, null);
  }

  /** Nothing is pending or queued: the numbers of the saves so far no longer matter. A save still pending keeps its record. */
  private settle(state: NodeState): void {
    if (state.pending.size > 0 || state.queued.size > 0) return;
    state.sent.clear();
    state.refused.clear();
    state.latest = 0;
  }
}

const dropRows = ({ row, sealed }: { row: KeptWrite | null; sealed: KeptWrite[] }): void => {
  for (const kept of [...sealed, ...(row ? [row] : [])]) void kept.drop();
};

const inkText = (doc: InkSaveBase | null | undefined): string => (doc === null || doc === undefined ? "" : typeof doc === "string" ? doc : encodeInk(doc));

/** The saver of one surface, kept for its lifetime. */
export function useInkSurfaceSaver(attr?: InkSaveOptions["attr"]) {
  const saver = useRef<InkSaver | null>(null);
  saver.current ??= new InkSaver(attr);
  const rebase = useCallback((nodeId: string, doc: InkSaveBase | null) => saver.current!.rebase(nodeId, doc), []);
  const save = useCallback((nodeId: string, next: InkSaveDoc, options?: InkSaveOptions) => saver.current!.save(nodeId, next, options), []);
  const keepAdded = useCallback((nodeId: string, added: InkSaveDoc) => saver.current!.keepAdded(nodeId, added), []);
  return { rebase, save, keepAdded };
}
