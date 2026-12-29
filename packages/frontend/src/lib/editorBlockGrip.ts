// The handle for fingers and pens (phones, tablets): beside the line the caret is on, in the margin left of the text.
// Holding it lifts the caret's part and a drag carries it, with the room it would land in (lib/editorBlockMove); a swipe
// that starts on it scrolls the note as anywhere else. The mouse's handle on a wide screen is components/ParagraphHandle;
// which screen gets which is decided where both are put in (components/EditorToolbars).
//
//   extensions: [..., blockGrip(() => noMouseHandle)]     beside lib/editorBlockMove's `blockMove`
//
// It must not disturb what the person is doing: it is outside the text's own box, showing or hiding it dispatches nothing
// (Android drops its selection handles when a script writes the selection), and a press on it keeps the editor's focus, so
// the keyboard stays. With text selected it is away: the system's selection handles are in that margin then.

import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { afterPause } from "./afterPause";
import { carryBlock, dragBlock, movableAt, type BlockCarry } from "./editorBlockMove";
import { t } from "./i18n";
import { scrollerAt } from "./scrollerAt";
import { beginTouchHold, createTouchPressGuard, holdSurface, isHoldPointer } from "./touchHold";

/** The widest it gets (the smallest comfortable target); where the margin is narrower, it takes the margin and no text. */
const GRIP_PX = 44;
/** Typing and caret moves settle this long before the part is looked up (that reads the note). */
const SETTLE_MS = 300;

/** Whether the person is at a caret in a note they can edit. */
const atCaret = (view: EditorView): boolean => view.hasFocus && !view.state.readOnly && view.state.selection.main.empty;

const caretLine = (view: EditorView): number => view.state.doc.lineAt(view.state.selection.main.head).from;

/** `here`: whether this screen has the grip at all, read each time. */
export const blockGrip = (here: () => boolean): Extension => ViewPlugin.fromClass(class {
  private readonly grip: HTMLButtonElement;
  /** Where the line the grip stands beside starts; null while it is away. */
  private line: number | null = null;
  private readonly guard = createTouchPressGuard();
  private carried: BlockCarry | null = null;
  private readonly settle = afterPause(() => this.place(), SETTLE_MS);
  /** Ask everything again once things settle: a resize is nothing `update` hears of. */
  private readonly again = () => this.settle.schedule();

  constructor(private readonly view: EditorView) {
    const doc = view.dom.ownerDocument;
    this.grip = doc.createElement("button");
    this.grip.type = "button";
    this.grip.className = "cm-block-grip";
    this.grip.hidden = true;
    this.grip.tabIndex = -1; // the keys move blocks too
    this.grip.setAttribute("aria-label", t("Hold and drag to move"));
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const dots = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    dots.setAttribute("d", "M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01");
    svg.append(dots);
    this.grip.append(svg);
    this.grip.addEventListener("pointerdown", this.press);
    // The editor keeps its focus, so the keyboard stays up.
    this.grip.addEventListener("mousedown", (e) => e.preventDefault());
    this.grip.addEventListener("contextmenu", (e) => { this.guard.swallow(e); });
    holdSurface(this.grip);
    view.scrollDOM.append(this.grip);
    // A window made wider or narrower may have become the other handle's screen.
    doc.defaultView?.addEventListener("resize", this.again);
    this.settle.schedule();
  }

  update(u: ViewUpdate) {
    const moved = u.docChanged || u.selectionSet || u.focusChanged;
    if (!moved) { if ((u.geometryChanged || u.viewportChanged) && this.line !== null) this.draw(); return; }
    // At once when it would stand beside the wrong thing; back once things have settled.
    if (u.docChanged || !here() || !atCaret(u.view) || caretLine(u.view) !== this.line) this.hide();
    this.settle.schedule();
  }

  destroy() {
    this.guard.cancel(); // a hold still going ends, and gives the block back
    this.settle.cancel();
    this.view.dom.ownerDocument.defaultView?.removeEventListener("resize", this.again);
    this.grip.remove();
  }

  private hide() {
    this.line = null;
    this.grip.hidden = true;
  }

  private place() {
    const view = this.view;
    // A composition can end on the words it already shows, with nothing for `update` to hear, and its end event does not
    // reach the page where the browser takes input through EditContext (Android Chrome): look again until it is over.
    if (view.composing) { this.settle.schedule(); return this.hide(); }
    if (!here() || !atCaret(view) || !movableAt(view, view.state.selection.main.head)) return this.hide();
    this.line = caretLine(view);
    // Placed before the next paint (a measure runs in the frame that would show it).
    this.grip.hidden = false;
    this.draw();
  }

  private draw() {
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        if (this.line === null) return null;
        const head = view.state.selection.main.head;
        const scroller = view.scrollDOM.getBoundingClientRect();
        const text = view.contentDOM.getBoundingClientRect();
        const caret = view.coordsAtPos(head, 1);
        const block = view.lineBlockAt(head);
        const middle = caret ? (caret.top + caret.bottom) / 2 : view.documentTop + block.top + view.defaultLineHeight / 2;
        const clip = Math.max(0, scrollerAt(view.scrollDOM).getBoundingClientRect().left);
        const width = Math.max(0, Math.min(GRIP_PX, Math.floor(text.left - clip) - 1));
        return {
          top: middle - GRIP_PX / 2 - scroller.top + view.scrollDOM.scrollTop,
          left: text.left - scroller.left + view.scrollDOM.scrollLeft - width - 1,
          width,
        };
      },
      write: (at) => {
        if (!at || this.line === null) return;
        this.grip.style.top = `${at.top}px`;
        this.grip.style.left = `${at.left}px`;
        this.grip.style.width = `${at.width}px`;
      },
    });
  }

  private readonly press = (e: PointerEvent) => {
    const view = this.view;
    if (e.button !== 0) return;
    e.preventDefault();
    if (!isHoldPointer(e.pointerType)) {
      dragBlock(view, view.state.selection.main.head, e, () => {});
      return;
    }
    beginTouchHold(e, this.guard, {
      onLift: () => {
        this.carried = carryBlock(view, view.state.selection.main.head, () => { this.carried = null; });
        this.carried?.lift();
      },
      onDrag: (x, y) => this.carried?.move({ clientX: x, clientY: y }),
      // Let go where it was picked up, without having gone anywhere: nothing moves.
      onRelease: (x, y, went) => {
        if (went) this.carried?.drop({ clientX: x, clientY: y });
        else this.carried?.end();
      },
      onAbort: () => this.carried?.end(),
    });
  };
});
