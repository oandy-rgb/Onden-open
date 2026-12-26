// Edit bookkeeping for hosts that show a book of pages, each with its own InkEngine (a PDF, a
// handwriting notebook): which engines are up, whose edits are not yet in the saved drawing, and
// which page undo and redo go to.
//
// Each page that is near the screen mounts an engine holding the page's drawing in page units
// (lib/pdf/pageUnits.ts for a PDF), so the engine's document IS the page: edits — strokes drawn,
// spans erased, an erase undone — are the page's new drawing, whatever the zoom. The session
// remembers every engine so edits outlive the engines themselves: a page that scrolls away
// (or a tool that is switched off) unmounts its engine mid-session.
//
// `apply` is the single way edits reach the host's envelope: it writes every page that changed
// since its last apply, so calling it again (settle timer, tool change, unmount, an engine
// leaving, the page going away) is harmless and one call is one edit. How one page's drawing is
// written into the envelope is the host's (`writePage`): the session knows pages only by key.

import { encodeInk, strokeKey } from "@onden/markdown/ink";
import type { InkEngine } from "./engine";
import type { InkModel } from "./model";
import type { EditOrder, OrderedStack } from "../editOrder";
import type { InkDocument, InkShape, InkStroke } from "./types";

/** Puts `doc` — page `key`, `ratio` = its height / width — into `envelope`; the same object when
 *  nothing needs writing. */
export type WritePage<Envelope> = (envelope: Envelope, key: string, doc: InkDocument, ratio: number) => Envelope;

interface Surface {
  engine: InkEngine;
  mirrors?: Set<InkEngine>;
  key: string;
  ratio: number;
  /** Signature of the engine content as last written to (or loaded from) the envelope. */
  applied: string;
  /** The page was taken out of the notebook; its history is not kept. */
  removed?: boolean;
}

/** What changed in an engine page: a cheap equality key. Which stroke is "the same" is decided by
 *  @onden/markdown's strokeKey (id, style, point count, first and last point), shared with the stored-value
 *  fingerprint: a moved or scaled selection changes it, an untouched stroke never does. */
export function pageSignature(doc: InkDocument): string {
  return `${doc.strokes.map((s) => JSON.stringify(strokeKey(s))).join(";")}|${JSON.stringify(doc.erased)}|${(doc.shapes ?? []).map((s) => `${s.id}@${s.start},${s.end}`).join(";")}`;
}

export class InkPageSession<Envelope> {
  private surfaces = new Map<string, Surface>();
  /** Pages with no engine up whose steps can still be undone or redone (only with an `order`: a notebook). */
  private parked = new Map<string, { model: InkModel; ratio: number }>();
  /** Surfaces that unmounted with edits not yet written, with their last content. */
  private retired: Array<{ key: string; ratio: number; doc: InkDocument }> = [];
  /** Pages by recency of the last pen/finger down: undo and redo go to the
   *  page being worked on, then to the others. */
  private recent: string[] = [];
  private pointersDown = 0;
  private settlePending = false;
  private settledHooks: Array<() => void> = [];
  /** Called when the strokes have settled (no pen down, debounce elapsed):
   *  the host commits then, so ink is saved without leaving drawing mode. */
  onSettled: (() => void) | null = null;
  /** Strokes or shapes just committed on page `key` (pen-up; `ratio` = its height / width): the host keeps them on the
   *  device at once (lib/ink/surfaceSaver keepAdded), before the settle commits the whole page. */
  onAdded: ((key: string, added: { strokes: InkStroke[]; shapes: InkShape[] }, ratio: number) => void) | null = null;
  /** Undo / redo availability changed (any surface). */
  onHistoryChange: ((canUndo: boolean, canRedo: boolean) => void) | null = null;

  /** `order`: what numbers the pages' steps (lib/editOrder), for a host that also undoes other layers. */
  /** A finger tap asked for undo / redo (InkEngine onUndoRequest): a host with other layers takes it, else that page's engine does. */
  onStep: ((direction: "undo" | "redo") => void) | null = null;

  constructor(private readonly writePage: WritePage<Envelope>, private readonly order?: EditOrder) {}

  /** Every page's steps as stacks of that order: the engines that are up, and the pages that have scrolled away. */
  stacks(): OrderedStack[] {
    return [...[...this.surfaces.values()].map((s) => s.engine), ...[...this.parked].map(([key, page]) => ({
      undoSeq: () => page.model.undoSeq(),
      redoSeq: () => page.model.redoSeq(),
      undo: () => this.stepParked(key, page, "undo"),
      redo: () => this.stepParked(key, page, "redo"),
    }))];
  }

  private stepParked(key: string, { model, ratio }: { model: InkModel; ratio: number }, direction: "undo" | "redo"): boolean {
    if (!model[direction]()) return false;
    this.retired.push({ key, ratio, doc: model.serialize() });
    this.historyChanged();
    this.strokesChanged();
    return true;
  }

  private dropParked(key: string): void {
    this.parked.get(key)?.model.forgetHistory();
    this.parked.delete(key);
  }

  /** Page `key` was taken out of the notebook: what was drawn on it goes, and its steps with it (none of them is on another
   *  page, so the others' steps stay reachable). */
  forgetPage(key: string): void {
    this.parked.delete(key);
    const surface = this.surfaces.get(key);
    if (surface) surface.removed = true;
  }

  /** An engine mounted on a page that has a history: carry on with it when the drawing is the one it was left with (strokes
   *  from another device may have been added); otherwise the history no longer fits and is given up. */
  private resume(key: string, engine: InkEngine): void {
    const kept = this.parked.get(key)?.model;
    if (!kept) return;
    const doc = engine.serialize();
    const take = pageSignature(kept.serialize()) === pageSignature(doc) ? () => {} : kept.takeStrokes(doc);
    if (!take) return this.dropParked(key);
    take();
    engine.resume(kept);
    this.parked.delete(key);
  }

  step(direction: "undo" | "redo", engine: InkEngine): void {
    if (this.onStep) this.onStep(direction);
    else engine[direction]();
  }

  /** A surface's engine reported a change (debounced). Commit once the pen is up. */
  strokesChanged(): void {
    if (this.pointersDown > 0) { this.settlePending = true; return; }
    this.settlePending = false;
    this.onSettled?.();
    for (const done of this.settledHooks.splice(0)) done();
  }

  /** A surface's engine committed new strokes or shapes (InkEngine onAdded). */
  added(key: string, added: { strokes: InkStroke[]; shapes: InkShape[] }): void {
    const surface = this.surfaces.get(key);
    if (surface) this.onAdded?.(key, added, surface.ratio);
  }

  pointerDown(): void { this.pointersDown += 1; }

  pointerUp(): void {
    this.pointersDown = Math.max(0, this.pointersDown - 1);
    if (this.pointersDown === 0 && this.settlePending) this.strokesChanged();
  }

  /** The engine drawing page `key`, while that page is near the screen. */
  engineOf(key: string): InkEngine | undefined { return this.surfaces.get(key)?.engine; }

  /** Nothing is waiting to be saved: no pen down, no edit still in its pause, and every page on screen shows exactly the drawing
   *  `docOf` has for it (a page that scrolled away with unwritten edits counts as waiting). */
  isClean(docOf: (key: string) => InkDocument | undefined): boolean {
    if (this.pointersDown || this.retired.length || this.settlePending) return false;
    for (const { key, engine } of this.surfaces.values()) {
      const doc = docOf(key);
      if (!doc || encodeInk(engine.serialize()) !== encodeInk(doc)) return false;
    }
    return true;
  }

  /** Puts strokes other devices drew (InkEngine.takeStrokes) on the pages that are on screen: every one of them first checks it can,
   *  and only then do they all change, so two panes never differ. A page that is not on screen reads its drawing when it mounts. */
  takeStrokes(updates: ReadonlyArray<{ key: string; after: InkDocument }>): boolean {
    const changes: Array<() => void> = [];
    for (const { key, after } of updates) {
      const surface = this.surfaces.get(key);
      if (!surface) {
        const kept = this.parked.get(key);
        if (kept) {
          const take = kept.model.takeStrokes(after);
          changes.push(take ?? (() => this.dropParked(key)));
        }
        continue;
      }
      const take = surface.engine.takeStrokes(after);
      if (!take) return false;
      changes.push(() => { take(); surface.applied = pageSignature(after); });
    }
    for (const change of changes) change();
    return true;
  }

  /** Runs `fn` once no pen is down and what was drawn has been handed to the host (`onSettled`): now, or when the pen that is
   *  down lifts. */
  whenSettled(fn: () => void): void {
    this.settledHooks.push(fn);
    this.strokesChanged();
  }

  touched(key: string): void {
    this.recent = [key, ...this.recent.filter((k) => k !== key)];
  }

  historyChanged(): void {
    const stacks = this.stacks();
    this.onHistoryChange?.(stacks.some((s) => s.undoSeq() !== null), stacks.some((s) => s.redoSeq() !== null));
  }

  /** Surfaces in the order undo / redo should try them. */
  private byRecency(): Surface[] {
    const order = [...this.recent, ...this.surfaces.keys()];
    return [...new Set(order)].flatMap((key) => this.surfaces.get(key) ?? []);
  }

  undo(): void {
    const target = this.byRecency().find((s) => s.engine.canUndo());
    if (target) { this.touched(target.key); target.engine.undo(); }
  }

  redo(): void {
    const target = this.byRecency().find((s) => s.engine.canRedo());
    if (target) { this.touched(target.key); target.engine.redo(); }
  }

  /** Space held: mouse / pen drags pan instead of drawing, on every page. */
  setSpaceHeld(held: boolean): void {
    for (const surface of this.surfaces.values()) {
      if (surface.mirrors) surface.mirrors.forEach(engine => engine.setSpaceHeld(held));
      else surface.engine.setSpaceHeld(held);
    }
  }

  /** Clear: every surface starts over empty (the host writes the empty envelope). */
  reset(): void {
    for (const key of [...this.parked.keys()]) this.dropParked(key);
    this.retired = [];
    for (const surface of this.surfaces.values()) {
      surface.engine.load(null);
      surface.applied = pageSignature(surface.engine.serialize());
    }
  }

  /** A page surface mounted; `engine` already holds the page's drawing. */
  attach(key: string, engine: InkEngine, ratio: number): void {
    const live = this.surfaces.get(key);
    if (live) {
      if (live.engine === engine) return;
      live.mirrors = engine.joinPage(live.engine);
    } else {
      if (this.order) {
        engine.numberStepsIn(this.order);
        this.resume(key, engine);
      }
      this.surfaces.set(key, { engine, key, ratio, applied: pageSignature(engine.serialize()) });
    }
    this.historyChanged();
  }

  /** Surface unmounting (page evicted / mode exit): keep its unwritten edits
   *  for the next apply, and ask for it now — the page may remount (reading the
   *  envelope) before the settle timer would. */
  detach(key: string, engine: InkEngine): void {
    const surface = this.surfaces.get(key);
    if (!surface) return;
    if (surface.engine !== engine) {
      if (surface.mirrors?.delete(engine)) this.onSettled?.();
      return;
    }
    surface.mirrors?.delete(engine);
    const remaining = surface.mirrors?.values().next().value;
    if (remaining) {
      surface.engine = remaining;
      this.onSettled?.();
      return;
    }
    this.surfaces.delete(key);
    const model = this.order && !surface.removed ? engine.history() : undefined;
    if (model && (model.canUndo() || model.canRedo())) this.parked.set(key, { model, ratio: surface.ratio });
    this.historyChanged();
    const doc = engine.serialize();
    if (pageSignature(doc) === surface.applied) return;
    this.retired.push({ key, ratio: surface.ratio, doc });
    this.onSettled?.();
  }

  /** The envelope with every unwritten edit applied; the same object when
   *  there is nothing to write. */
  apply(envelope: Envelope): Envelope {
    let next = envelope;
    const retired = this.retired;
    this.retired = [];
    for (const { key, ratio, doc } of retired) next = this.writePage(next, key, doc, ratio);
    for (const surface of this.surfaces.values()) {
      const doc = surface.engine.serialize();
      const signature = pageSignature(doc);
      if (signature === surface.applied) continue;
      surface.applied = signature;
      next = this.writePage(next, surface.key, doc, surface.ratio);
    }
    return next;
  }
}

/** What a page's ink surface asks of the session whatever the envelope is (PageInkSurface). */
export type PageSurfaceSession = Pick<InkPageSession<unknown>, "historyChanged" | "strokesChanged" | "added" | "pointerDown" | "pointerUp" | "touched" | "attach" | "detach" | "step">;
