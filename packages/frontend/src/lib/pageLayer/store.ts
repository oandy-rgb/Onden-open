// What the controllers of a note's page layers — the text boxes (lib/pageText)
// and the pictures (lib/pageImages) — have in common: the document and its
// undo / redo stacks (snapshots: one undo is one decision), each view’s selected
// item, subscribers (useSyncExternalStore), and saving a settled value with
// the value it was made from. A layer adds its own edits and says when each
// one is saved; it does not keep a second copy of any of this.
//
// A value a newer version wrote (readOnly) is shown and refuses every edit, so
// nothing the layer does not understand is rewritten.

const HISTORY_LIMIT = 100;

/** The item being worked on. One per view. */
export type LayerSelection = { pageKey: string; id: string };

/** Owned by the open notebook. A second surface joins its live document,
 *  even if its attribute read finished after the first edit. */
export type PageLayer<Doc> = { current?: LayerData<Doc> };
type LayerData<Doc> = {
  doc: Doc;
  past: Doc[];
  future: Doc[];
  base: string | null;
  saved: string;
  newer: boolean;
  listeners: Set<() => void>;
  historySteps: number;
};

export abstract class PageLayerStore<Doc, Sel extends LayerSelection> {
  private readonly data: LayerData<Doc>;
  private lastStep = -1;
  protected get doc(): Doc { return this.data.doc; }
  protected set doc(next: Doc) { this.data.doc = next; }
  /** A preview or typing burst ends when another view starts an edit. */
  protected get ownsStep(): boolean { return this.lastStep === this.data.historySteps; }
  protected cancelStep(): void {
    if (this.readOnlyValue || !this.ownsStep) return;
    const before = this.data.past.pop();
    if (!before) return;
    this.data.historySteps++;
    this.doc = before;
    this.emit();
  }
  protected selection: Sel | null = null;
  protected get readOnlyValue(): boolean { return this.viewOnly || this.data.newer; }

  /** `encode` makes the settled stored value of a document; `save` writes one
   *  (with the value it was made from). */
  protected constructor(
    doc: Doc,
    initial: string | null,
    private readonly viewOnly: boolean,
    newer: boolean,
    private readonly encode: (doc: Doc) => string,
    private readonly write: (value: string, base: string | null) => void,
    layer: PageLayer<Doc> = {},
  ) {
    this.data = layer.current ??= {
      doc, newer, base: initial, saved: encode(doc), past: [], future: [], historySteps: 0, listeners: new Set(),
    };
    if (newer) this.data.newer = true;
  }

  // ── Reading (useSyncExternalStore: subscribe + getSnapshot) ────────────────

  readonly subscribe = (listener: () => void): (() => void) => {
    // A peer can remove this view's selection. Undo restores the item,
    // without re-opening its editor or taking the keyboard back.
    const notify = () => { this.selection = this.getSelection(); listener(); };
    this.data.listeners.add(notify);
    return () => { this.data.listeners.delete(notify); };
  };
  readonly getSnapshot = (): Doc => this.doc;
  readonly getSelection = (): Sel | null => {
    const sel = this.selection;
    return sel && this.hasSelected(sel) ? sel : null;
  };

  get readOnly(): boolean { return this.readOnlyValue; }
  get canUndo(): boolean { return !this.readOnlyValue && this.data.past.length > 0; }
  get canRedo(): boolean { return !this.readOnlyValue && this.data.future.length > 0; }
  /** Counts every change of the undo / redo stacks (an edit stacked, an undo, a redo). Unequal to an earlier reading: something was done
   *  since (a stack's length cannot tell: it stays the same at the history limit, and after an undo then an edit). */
  get historyVersion(): number { return this.data.historySteps; }

  undo(): boolean { return this.travel(this.data.past, this.data.future); }
  redo(): boolean { return this.travel(this.data.future, this.data.past); }

  // ── For the layer ──────────────────────────────────────────────────────────

  /** Whether the selected item is still in the document (a removal clears the selection). */
  protected abstract hasSelected(selection: Sel): boolean;
  /** An undo or redo moved the document (the layer closes any step it had open). */
  protected travelled(): void {}

  /** Put the current document on the undo stack, ahead of an edit; the redo stack is dropped. */
  protected stack(): void {
    this.lastStep = ++this.data.historySteps;
    this.data.past.push(this.doc);
    if (this.data.past.length > HISTORY_LIMIT) this.data.past.shift();
    this.data.future = [];
  }

  private travel(from: Doc[], to: Doc[]): boolean {
    const target = this.readOnlyValue ? undefined : from.pop();
    if (!target) return false;
    this.data.historySteps += 1;
    to.push(this.doc);
    this.doc = target;
    this.travelled();
    this.emit();
    this.persist();
    return true;
  }

  /** Write the document if it differs from the last save. */
  protected persist(): void {
    if (this.readOnlyValue) return;
    const value = this.encode(this.doc);
    if (value === this.data.saved) return;
    const base = this.data.base;
    this.data.saved = value;
    this.data.base = value;
    this.write(value, base);
  }

  protected emit(): void {
    this.selection = this.getSelection();
    for (const listener of this.data.listeners) listener();
  }
}
