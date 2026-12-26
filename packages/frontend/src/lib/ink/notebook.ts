import type { PageTextDoc } from "@onden/markdown/page-text";
import type { PageImagesDoc } from "@onden/markdown/page-images";
import type { PageLayer } from "../pageLayer";
import { blankPageRecord, emptyInkPages, encodeInk, inkPageOrder, withPageDoc, type InkPages } from "@onden/markdown/ink";
import { INK_PAGE_KEY } from "@onden/markdown/page-text";
import { notebookWithOnly, onlyAddsStrokes } from "./additions";
import { InkPageSession } from "./pageSession";
import { EditOrder } from "../editOrder";

/** An open book owns the latest page envelope and a single dirty check, including
 *  edits made between a pen lift and React's next render. Each viewport supplies
 *  its own paint surfaces, and any editable one can flush the book. */
export class InkNotebook {
  /** Strokes, text boxes and pictures undo and redo in the one order they were done in (lib/editOrder). */
  readonly order = new EditOrder();
  readonly textLayer: PageLayer<PageTextDoc> = { order: this.order };
  readonly imageLayer: PageLayer<PageImagesDoc> = { order: this.order };
  readonly session = new InkPageSession<InkPages>(withPageDoc, this.order);
  private readonly readers = new Set<() => void>();
  private readonly views = new Set<{ flush: (() => void) | null; history: (undo: boolean, redo: boolean) => void; keep?: (only: InkPages) => void; step?: (direction: "undo" | "redo") => void }>();
  private pages: InkPages;

  constructor(initial?: InkPages | null) {
    const base = initial ?? emptyInkPages();
    this.pages = base.pages.page ? base : { ...base, pages: { page: blankPageRecord("page"), ...base.pages } };
    this.session.onSettled = () => {
      for (const view of this.views) if (view.flush) return view.flush();
    };
    // At pen-up: the pages holding only the strokes just drawn, for the first editable view to keep on the device at once.
    this.session.onAdded = (key, added) => {
      const only = notebookWithOnly(this.pages, key, added);
      if (!only) return;
      for (const view of this.views) if (view.keep) return view.keep(only);
    };
    this.session.onStep = (direction) => {
      for (const view of this.views) if (view.step) return view.step(direction);
    };
    this.session.onHistoryChange = (undo, redo) => { for (const view of this.views) view.history(undo, redo); };
  }

  snapshot = () => this.pages;
  subscribe = (read: () => void) => {
    this.readers.add(read);
    return () => { this.readers.delete(read); };
  };

  listen(flush: (() => void) | null, history: (undo: boolean, redo: boolean) => void, keep?: (only: InkPages) => void, step?: (direction: "undo" | "redo") => void) {
    const view = { flush, history, keep, step };
    this.views.add(view);
    this.session.historyChanged();
    return () => { this.views.delete(view); };
  }

  /** The book as the server now holds it (`laidOut`, built the way the book was laid out): taken when it is what is shown plus strokes
   *  other devices drew and another order of the same pages ("taken", also when nothing differs). Anything else leaves everything
   *  as it is and the next save merges as it always did: "wait" when only this device's pen or unsaved work is in the way, "behind"
   *  when the server's book is something else (a page added or removed, a stroke changed or taken away) that only reopening shows. Every open view changes together, and the undo history stays:
   *  none of this is an edit of this device. A page's size and background stay as they are shown. */
  adopt(laidOut: InkPages): "taken" | "wait" | "behind" {
    const shown = this.pages;
    // The book always has its first page, even where that page is only a carrier that no list names.
    const remote = laidOut.pages[INK_PAGE_KEY] ? laidOut : { ...laidOut, pages: { [INK_PAGE_KEY]: shown.pages[INK_PAGE_KEY]!, ...laidOut.pages } };
    const keys = Object.keys(shown.pages);
    if (keys.length !== Object.keys(remote.pages).length || keys.some((key) => !remote.pages[key])) return "behind";
    const order = remote.order ? inkPageOrder(remote) : null;
    const reordered = !!order && inkPageOrder(shown).join("\n") !== order.join("\n");
    if (reordered && [...order].sort().join("\n") !== [...inkPageOrder(shown)].sort().join("\n")) return "behind";
    const changed = keys.filter((key) => shown.pages[key]!.doc !== remote.pages[key]!.doc && encodeInk(shown.pages[key]!.doc) !== encodeInk(remote.pages[key]!.doc));
    if (changed.some((key) => !onlyAddsStrokes(shown.pages[key]!.doc, remote.pages[key]!.doc))) return "behind";
    if (!changed.length && !reordered) return "taken";
    if (!this.session.isClean((key) => this.pages.pages[key]?.doc)) return "wait";
    const updates = changed.map((key) => ({ key, after: remote.pages[key]!.doc }));
    if (!this.session.takeStrokes(updates)) return "wait";
    // A page that is not on screen has no engine to ask: it reads the book when it mounts.
    const pages = { ...shown.pages };
    for (const { key, after } of updates) pages[key] = { ...pages[key]!, doc: after };
    this.edit(() => ({ ...shown, pages, ...(reordered ? { order: remote.order } : {}) }));
    return "taken";
  }

  edit(change: (pages: InkPages) => InkPages): InkPages | null {
    const next = change(this.pages);
    if (next === this.pages) return null;
    this.pages = next;
    for (const read of this.readers) read();
    return next;
  }
}
