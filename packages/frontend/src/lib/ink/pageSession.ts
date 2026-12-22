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
}

/** What changed in an engine page: a cheap equality key. Which stroke is "the same" is decided by
 *  @onden/markdown's strokeKey (id, style, point count, first and last point), shared with the stored-value
 *  fingerprint: a moved or scaled selection changes it, an untouched stroke never does. */
export function pageSignature(doc: InkDocument): string {
  return `${doc.strokes.map((s) => JSON.stringify(strokeKey(s))).join(";")}|${JSON.stringify(doc.erased)}|${(doc.shapes ?? []).map((s) => `${s.id}@${s.start},${s.end}`).join(";")}`;
}

export class InkPageSession<Envelope> {
  private surfaces = new Map<string, Surface>();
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

  constructor(private readonly writePage: WritePage<Envelope>) {}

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
      if (!surface) continue;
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
    const engines = [...this.surfaces.values()].map((s) => s.engine);
    this.onHistoryChange?.(engines.some((e) => e.canUndo()), engines.some((e) => e.canRedo()));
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
export type PageSurfaceSession = Pick<InkPageSession<unknown>, "historyChanged" | "strokesChanged" | "added" | "pointerDown" | "pointerUp" | "touched" | "attach" | "detach">;
