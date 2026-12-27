import { type Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { isImeComposing } from "./keys";

// Whether an IME is composing, as editor state. A transaction filter or a
// decoration field has no view to ask, so the view tells the state: the DOM's
// composition events, or, where CodeMirror reads input through an EditContext
// (Chrome on Android), the edit that starts a composition and the context's
// own end event, which never reach the editor's DOM. While it
// is true nothing the editor draws (a widget, a decoration) is added, removed
// or replaced and no hidden mark is moved: the composed text is the browser's
// until the candidate is chosen. Every extension that draws over the text
// (editorBlocks, editorCheckboxes, editorCallouts, editorTables) reads this one.

const setComposing = StateEffect.define<boolean>();

export const composingField = StateField.define<boolean>({
  create: () => false,
  update(on, tr) {
    for (const e of tr.effects) if (e.is(setComposing)) return e.value;
    // CodeMirror marks a composition's first edit this way however the input arrived, and only its first: once it
    // ends nothing is marked `.start` again, so this cannot turn it back on after the end.
    return on || tr.isUserEvent("input.type.compose.start");
  },
});

const domComposing = EditorView.domEventHandlers({
  compositionstart(_event, view) { view.dispatch({ effects: setComposing.of(true) }); return false; },
  compositionend(_event, view) { view.dispatch({ effects: setComposing.of(false) }); return false; },
});

/** Where input comes through an EditContext, its end event; and when CodeMirror decides a composition is over without
 *  one (it does for some deletes), the next update after that. */
const editContextComposing = ViewPlugin.fromClass(class {
  context: EventTarget | null = null;
  ending = false;
  constructor(readonly view: EditorView) { this.bind(); }
  readonly onEnd = () => this.end();
  bind() {
    const context = (this.view.contentDOM as { editContext?: EventTarget | null }).editContext ?? null;
    if (context === this.context) return;
    this.context?.removeEventListener("compositionend", this.onEnd);
    context?.addEventListener("compositionend", this.onEnd);
    this.context = context;
  }
  end() {
    if (this.ending || !this.view.state.field(composingField, false)) return;
    this.ending = true;
    // Not inside an update: the context's events and this plugin's own check both can come during one.
    queueMicrotask(() => {
      this.ending = false;
      if (this.view.state.field(composingField, false) && !this.view.compositionStarted) this.view.dispatch({ effects: setComposing.of(false) });
    });
  }
  update() {
    this.bind();
    if (this.context && !this.view.compositionStarted) this.end();
  }
  destroy() { this.context?.removeEventListener("compositionend", this.onEnd); }
});

export const trackComposing: Extension = [domComposing, editContextComposing];

/** The composition has just ended in this update: whatever was held back is drawn now. */
export function composingEnded(update: ViewUpdate): boolean {
  return update.startState.field(composingField, false) === true && update.state.field(composingField, false) === false;
}

/** A plugin whose decorations come from `build` over the visible text. While an IME is composing they are held
 *  back (positions follow the edit, nothing appears or goes); they are built again when the text, the viewport or
 *  the parse changes, and the moment the composition ends. `provide` adds facets that read the decorations. */
export function composingSafeDecorations(
  build: (view: EditorView) => DecorationSet,
  provide?: (plugin: ViewPlugin<{ decorations: DecorationSet }>) => Extension,
  /** Something else `build` reads changed in this update (a facet, a field): build again too. */
  alsoWhen?: (update: ViewUpdate) => boolean,
): Extension {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(u: ViewUpdate) {
      if (u.view.composing || u.state.field(composingField, false)) {
        if (u.docChanged) this.decorations = this.decorations.map(u.changes);
        return;
      }
      if (u.docChanged || u.viewportChanged || composingEnded(u) || syntaxTree(u.startState) !== syntaxTree(u.state) || alsoWhen?.(u)) this.decorations = build(u.view);
    }
  }, { decorations: (p) => p.decorations, provide: provide ? (p) => provide(p) : undefined });
  return [composingField, trackComposing, plugin];
}

/** The Enter that picks an IME candidate belongs to the IME: some browsers deliver it as a keydown named "Enter"
 *  (marked composing, or keyCode 229) before or after `compositionend`, when `view.composing` no longer tells.
 *  This stands in front of every Enter binding of the editor and takes that press, so no list, quote or newline
 *  command runs on it. Returning true makes CodeMirror call preventDefault on the keydown; the IME's own commit
 *  does not come from that keydown, so the chosen candidate is still inserted. */
export const imeEnterGuard: Extension = Prec.highest(keymap.of([
  { any: (_view, event) => event.key === "Enter" && isImeComposing(event) },
]));
