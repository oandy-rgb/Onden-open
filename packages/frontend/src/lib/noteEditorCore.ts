// The one Markdown-editing core: what makes a CodeMirror view edit a note the way the note editor does, with nothing
// that only one host knows (a toolbar, a menu's UI, AI, focus mode, folding, which note is open). The note editor
// (components/MarkdownEditor) is built on it; any other place that edits Markdown text uses it rather than a second
// set of extensions, so a fix to typing in a note is a fix everywhere the same text is typed.
//
//   const view = new EditorView({ state: EditorState.create({ doc, extensions: [
//     noteEditorCore({
//       embeds: () => ({ nodes, from: null }),        // what `![[…]]` and tables resolve against
//       readOnly: false,                               // later: setNoteEditorReadOnly(view, on)
//       taskWords: ["task"],                           // later: setNoteEditorTaskWords(view, words)
//       host: [hostTheme, hostKeys, hostListener],     // the host's own extensions, placed by the core (below)
//     }),
//   ] }) });
//   restartNoteEditorHistory(view);                    // another text was loaded: undo must not reach back into the old one
//   completionTriggerAt(view.state);                   // the `[[` / `/` / `#` / `((`… being typed at the caret, for the host's menu
//
// What the core holds:
//   parsing      editorMarkdownLanguage + its highlight style; links styled as the preview renders them (editorLinks)
//   drawing      block chips and task icons (editorBlocks), formulas / embeds / pictures / tables / callouts / checkboxes
//                (editorRendered), code highlighting once a fence appears, frontmatter
//   keys         Enter (lists, quotes, checkboxes, a `{…}` paragraph cut in two, the blank line left when a block ends:
//                lib/editorAfterBlock), Shift+Enter, Tab / Shift+Tab, grapheme-wise arrows, format shortcuts, history
//   touch        editorKeyboard (with editorTouch: a tap under the last line opens a paragraph, the caret above the bar)
//   paste        no paste into a read-only text; pictures through the host; a copied part link bound; a URL over a selection
//   completion   where a menu trigger is being typed (completionTriggerAt); the list and its UI stay the host's
//
// Order is part of the contract. The host's extensions sit after the core's drawing and before the core's keys:
//   - CodeMirror's default keymap closes the core's keys, so a host binding for the same key (a menu's arrows and Escape) must
//     come earlier to run first;
//   - a host decoration ranks below the core's (an embed line wins over a host's marks inside it).
// A host never puts the core's pieces in itself (the guard noteEditorCore.guard.test.ts keeps a Markdown editor
// view to the files that compose this core).
import { EditorView, keymap } from "@codemirror/view";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { defaultKeymap, history, historyField, insertNewlineAndIndent } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { isHttpUrl, splitTaggedParagraph } from "@onden/markdown";
import { editorMarkdownLanguage, mdHighlight } from "./editorMarkdownLanguage";
import { editorLinks } from "./editorLinks";
import { editorKeyboard } from "./editorKeyboard";
import { swallowDuplicateListMarker } from "./editorListInput";
import { tabInTable } from "./editorTables";
import { imeEnterGuard } from "./editorComposing";
import { trailingGroups } from "@onden/markdown/block-id";
import { blockCardsOff, blockTaskWords, editorBlocks, endsWithTaskTag } from "./editorBlocks";
import { editorRendered } from "./editorRendered";
import { editorEmbeds, type EmbedContext } from "./editorEmbeds";
import { codeHighlightOnDemand } from "./editorCodeHighlightOnDemand";
import { editorFrontmatter } from "./editorFrontmatter";
import { clusterKeymap } from "./editorCharKeys";
import { dispatchUserEdit, formatKeyBindings, historyKeys, stepOutOfClosingMark, listIndentWidth, toggleWrap } from "./editorFormat";
import { gapBeforeNewParagraph, leaveMarkupStep } from "./editorAfterBlock";
import { detectPopupTrigger, inFencedCode, popupBlockedAt, type CompletionType } from "./editorCompletion";
import { pastedMediaFiles } from "./mediaInsert";
import { isAppleTouchDevice } from "./browserAppInstall";
import { homeScreenEnv } from "./browserNetwork";
import { pasteBlockLink } from "./blockSafety";
import { caretInText } from "./editorCaretInText";

/** A link just copied from a paragraph, pasted here: which note this text is and whether the editor still holds it
 *  (lib/blockSafety pasteBlockLink). Read at the moment of the paste. */
type PartLinkPaste = Parameters<typeof pasteBlockLink>[2];

type NoteEditorCoreOptions = {
  /** What embeds (`![[…]]`, a block's picture, a task) and tables resolve against, read whenever they draw. */
  embeds: () => EmbedContext;
  /** The text can't be edited (and takes no paste). Changed later with setNoteEditorReadOnly. */
  readOnly?: boolean;
  /** The workspace's names for the tasks tag (`{task}`), so a task line shows as a task. Changed later with setNoteEditorTaskWords. */
  taskWords?: readonly string[];
  /** The review module is off: `{{review}}` reads as written. Changed later with setNoteEditorCardsOff. */
  cardsOff?: boolean;
  /** Asked first on every Enter and Shift+Enter (not during an IME composition): true when the host took the key — an
   *  open suggestion list applies its item — and the core's Enter rules must not run. */
  enterFirst?: (view: EditorView) => boolean;
  /** After a format shortcut (Mod-b / Mod-i / Mod-u) changed the text and the editor took focus back. */
  afterFormat?: () => void;
  /** Pictures, audio or video pasted with no text beside them, in clipboard order. Without it they are not taken
   *  specially and the paste goes on as CodeMirror's own. */
  pasteMedia?: (files: File[]) => void;
  /** Undo history to carry on with (noteEditorHistory of a view that held exactly this text). */
  history?: unknown;
  /** Binds a pasted paragraph link to its paragraph. Without it such a link pastes as plain text. */
  partLinkPaste?: () => PartLinkPaste;
  /** The host's own extensions (theme, its menus' keys, its listeners, its decorations), placed by the core; see the
   *  order rule at the top of this file. */
  host?: Extension;
};

const readOnlySlot = new Compartment();
const taskWordsSlot = new Compartment();
const cardsOffSlot = new Compartment();
const historySlot = new Compartment();
const NO_TASK_WORDS: readonly string[] = [];

const readOnlyExtension = (on: boolean): Extension => (on ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []);

/** Make the text editable (false) or not (true), in place. */
export function setNoteEditorReadOnly(view: EditorView, on: boolean): void {
  view.dispatch({ effects: readOnlySlot.reconfigure(readOnlyExtension(on)) });
}

/** The workspace's names for the tasks tag changed. */
export function setNoteEditorTaskWords(view: EditorView, words: readonly string[]): void {
  view.dispatch({ effects: taskWordsSlot.reconfigure(blockTaskWords.of(words)) });
}

/** The review module was turned on or off. */
export function setNoteEditorCardsOff(view: EditorView, off: boolean): void {
  view.dispatch({ effects: cardsOffSlot.reconfigure(blockCardsOff.of(off)) });
}

/** Start the undo history afresh (another text was loaded into the same view): undo can never bring the previous
 *  text back into this one. */
export function restartNoteEditorHistory(view: EditorView): void {
  view.dispatch({ effects: historySlot.reconfigure([]) });
  view.dispatch({ effects: historySlot.reconfigure(history()) });
}

/** The view's undo history, for a view opened later on the same text. */
export function noteEditorHistory(state: EditorState): unknown {
  return state.field(historyField, false);
}

/** The menu trigger being typed just before the caret — `[[` (wikilink), `/`, `#`, `{`, `((`, `@`… — with the words
 *  typed after it and where its marker starts; null when nothing is being typed, or inside code or a formula. */
export function completionTriggerAt(state: EditorState): { type: CompletionType; query: string; triggerStart: number } | null {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const m = detectPopupTrigger(state.doc.sliceString(line.from, pos), popupBlockedAt(state, pos));
  return m ? { type: m.type, query: m.query, triggerStart: line.from + m.markerIndex } : null;
}

// The bullet marks that make a line a list item: one source for Enter (both paths) and Tab.
const BULLET = "[-*+]";
const LIST_ITEM_START = new RegExp(`^(\\s*)(${BULLET}|\\d+\\.) `);
const QUOTE_OR_CHECKBOX_LINE = new RegExp(`^((?:>[ \\t]?)*)(\\s*(?:${BULLET} \\[[ xX]\\] |${BULLET} |\\d+\\. )?)(.*)$`);

/** The Enter cases the markdown language's own Enter (continue a list) gets wrong or lacks: a quote, an empty checkbox,
 *  a `{…}` paragraph. Registered ahead of it (Prec.highest: lang-markdown's is Prec.high); anything else returns false
 *  and lang-markdown continues the list (renumbering what follows). */
function blockEnter(view: EditorView, soft: boolean): boolean {
  const sel = view.state.selection.main;
  // Several carets: each line's own continuation is lang-markdown's job.
  if (!sel.empty || view.state.selection.ranges.length > 1) return false;
  let pos = sel.head;
  const line = view.state.doc.lineAt(pos);

  // Just before a task's `{…}` (its icon) or inside it reads as the end of the line: the tag stays on this one.
  const marks = trailingGroups(line.text, 0, line.text.trimEnd().length)[0];
  const tagAt = marks ? line.text.slice(0, marks.from).trimEnd().length : undefined;
  if (tagAt !== undefined && endsWithTaskTag(view.state, line.text) && pos >= line.from + tagAt && pos < line.from + line.text.trimEnd().length) {
    pos = line.to;
    view.dispatch({ selection: { anchor: pos } });
  }

  // A paragraph with a `{…}` is one item (task, review card) because of it, and the `{…}` counts only on its last line:
  // Enter anywhere in it cuts it into two paragraphs, and the item stays with the half that has the `{…}` (業主
  // 2026-11-08, @onden/markdown splitTaggedParagraph / splitAnchorSpan). Shift+Enter is `soft`: a line break inside
  // the same paragraph. A touch keyboard has no Shift, so there Enter always cuts.
  if (!soft && line.text.length > 0) {
    const cut = splitTaggedParagraph(view.state.doc.toString(), pos);
    if (cut) {
      dispatchUserEdit(view, { changes: { from: cut.at, insert: cut.insert }, selection: { anchor: cut.caret } });
      return true;
    }
  }

  // A quote (`> `, nested `> > `, a callout's `> [!note]` title included) and a checkbox item: the
  // next line keeps the same marks; Enter on a line with nothing after its marks leaves them, one
  // level at a time (the list mark inside a quote, then one `>`), as on an empty list item.
  // Judged on the whole line, so Enter right after the marks splits the line and keeps them.
  const m = line.text.match(QUOTE_OR_CHECKBOX_LINE);
  if (!m) return false;
  const [, quoteMarks, listMark, rest] = m as unknown as [string, string, string, string];
  const isCheckbox = /\[[ xX]\] $/.test(listMark);
  // Plain bullets and numbers outside a quote are lang-markdown's (it renumbers what follows).
  if (!quoteMarks && !isCheckbox) return false;
  const marksEnd = line.from + quoteMarks.length + listMark.length;
  // Inside the marks is lang-markdown's; a checkbox is one unit, so a caret just after its `]` (before
  // the space) counts as after it.
  if (pos < marksEnd - (isCheckbox ? 1 : 0)) return false;
  const at = Math.max(pos, marksEnd);
  if (inFencedCode(view.state.doc.sliceString(0, line.from))) return false;
  if (!rest.trim()) {
    const left = listMark.trim() ? quoteMarks : quoteMarks.replace(/>[ \t]?$/, "");
    // Leaving the block altogether: a blank line stays above the caret, so what is typed next is a new paragraph.
    const gap = /\S/.test(left) ? "" : gapBeforeNewParagraph(view.state.doc, line.number);
    dispatchUserEdit(view, { changes: { from: line.from, to: line.to, insert: gap + left }, selection: { anchor: line.from + gap.length + left.length } });
    return true;
  }
  const quoteNext = quoteMarks ? quoteMarks.trimEnd() + " " : "";
  // A box that came from a `{task}` stays with that line: the next one continues the bullet only.
  const listNext = isCheckbox ? (endsWithTaskTag(view.state, rest) ? listMark.replace(/\[[ xX]\] $/, "") : listMark.replace(/\[[ xX]\]/, "[ ]"))
    : /^\s*\d+\. $/.test(listMark) ? listMark.replace(/\d+/, (n) => String(Number(n) + 1)) : listMark;
  const prefix = `\n${quoteNext}${listNext}`;
  dispatchUserEdit(view, { changes: { from: at, insert: prefix }, selection: { anchor: at + prefix.length } });
  return true;
}

function tab(view: EditorView): boolean {
  if (view.composing) return false;
  if (tabInTable(view, false)) return true;
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  if (LIST_ITEM_START.test(line.text)) {
    // A child item must start at or after its parent's content ("1. " is 3 wide: two spaces would leave it a sibling).
    dispatchUserEdit(view, { changes: { from: line.from, insert: " ".repeat(listIndentWidth(line.text)) } });
  } else {
    dispatchUserEdit(view, { changes: { from: pos, insert: "  " } });
  }
  return true;
}

function shiftTab(view: EditorView): boolean {
  if (view.composing) return false;
  if (tabInTable(view, true)) return true;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (line.text.startsWith("  ")) {
    dispatchUserEdit(view, { changes: { from: line.from, to: line.from + 2, insert: "" } }, "delete");
    return true;
  }
  if (line.text.startsWith("\t")) {
    dispatchUserEdit(view, { changes: { from: line.from, to: line.from + 1, insert: "" } }, "delete");
    return true;
  }
  return false;
}

/** The core's extensions, with the host's own placed between its drawing and its keys (see the top of this file). */
export function noteEditorCore(options: NoteEditorCoreOptions): Extension {
  const { enterFirst, afterFormat, pasteMedia, partLinkPaste } = options;

  // The Prec.highest Enter: the host first (an open list), then the block rules. IME guard: an Enter mid-composition
  // is the user committing a CJK candidate; CodeMirror / the IME handle it.
  const enterBeforeMarkdown = (view: EditorView, soft = false): boolean => {
    if (view.composing) return false;
    if (enterFirst?.(view)) return true;
    stepOutOfClosingMark(view);
    return blockEnter(view, soft);
  };
  // Enter where lang-markdown's Enter is not in front (touch keyboards reach it through beforeinput): the list
  // continues the way it does on a desktop, by lang-markdown's own command (whole-line judgement, renumbering, nothing
  // in a code block; a selection is left to the caller's plain newline, which replaces it).
  const enter = (view: EditorView, soft = false): boolean => {
    if (enterBeforeMarkdown(view, soft)) return true;
    if (view.composing) return false;
    return leaveMarkupStep(view);
  };

  const drawing: Extension = [
    historySlot.of(options.history ? [history(), historyField.init(() => options.history as never)] : history()),
    editorMarkdownLanguage(),
    EditorView.lineWrapping,
    syntaxHighlighting(mdHighlight),
    editorLinks,
    readOnlySlot.of(readOnlyExtension(options.readOnly ?? false)),
    editorKeyboard(),
    editorBlocks,
    taskWordsSlot.of(blockTaskWords.of(options.taskWords ?? NO_TASK_WORDS)),
    cardsOffSlot.of(blockCardsOff.of(options.cardsOff ?? false)),
    editorRendered(editorEmbeds(options.embeds), options.embeds),
    codeHighlightOnDemand,
    editorFrontmatter,
  ];

  const keys: Extension = [
    // A read-only text takes no paste at all. CodeMirror's own paste checks that, but the handlers ahead of it
    // (lang-markdown's paste-a-URL-over-a-selection, the core's below) do not, so this one stands in front of them.
    Prec.highest(EditorView.domEventHandlers({
      paste(e, view) { if (!view.state.readOnly) return false; e.preventDefault(); return true; },
    })),
    imeEnterGuard,
    swallowDuplicateListMarker,
    Prec.highest(keymap.of([
      { key: "Enter", run: (v) => enterBeforeMarkdown(v) },
      // Shift+Enter: a line break inside the same paragraph, never a cut (a touch keyboard has no Shift: its Enter cuts).
      { key: "Shift-Enter", run: (v) => { if (v.composing) return false; if (!enter(v, true)) insertNewlineAndIndent(v); return true; } },
    ])),
    keymap.of([
      ...formatKeyBindings((v, from, to, before, after) => {
        toggleWrap(v, from, to, before, after);
        v.focus();
        afterFormat?.();
      }),
      { key: "Enter", run: (v) => enter(v) },
      { key: "Tab", run: tab },
      { key: "Shift-Tab", run: shiftTab },
      ...clusterKeymap,
      ...defaultKeymap,
      ...historyKeys,
    ]),
    EditorView.domEventHandlers({
      // Android Chrome (and its emulation) routes Enter through
      // CM6's delayAndroidKey path, which waits for the virtual
      // keyboard's own DOM mutation and silently DROPS the key when
      // none arrives (e.g. right after typing, force=false) — Enter
      // produced no line break on mobile. Handle the input intent
      // directly: insertParagraph/insertLineBreak becomes a real
      // newline via the same path as the desktop Enter keymap.
      // Desktop is unaffected (the keydown keymap preventDefaults
      // first, so beforeinput never fires); IME composition is left
      // alone — preventDefault mid-composition breaks GBoard.
      // An iPhone or iPad is left to CodeMirror, which lets the system break the line and then runs the Enter keys itself:
      // handled here as well, one Enter broke the line twice and took the next character with it.
      beforeinput(e, view) {
        if (e.inputType !== "insertParagraph" && e.inputType !== "insertLineBreak") return false;
        if (view.composing || isAppleTouchDevice(homeScreenEnv())) return false;
        e.preventDefault();
        if (!enter(view)) insertNewlineAndIndent(view);
        return true;
      },
      paste(e, view) {
        // Pictures only when the clipboard holds no text (a spreadsheet range brings a preview image along).
        const clip = e.clipboardData;
        if (pasteMedia) {
          const media = pastedMediaFiles(
            Array.from(clip?.items ?? []).flatMap((i) => (i.kind === "file" ? [i.getAsFile()] : [])).filter((f): f is File => !!f),
            clip?.getData("text/plain") ?? "",
          );
          if (media.length > 0) {
            e.preventDefault();
            pasteMedia(media);
            return true;
          }
        }
        // A part link copied from a paragraph: it goes in, and is bound to that paragraph.
        const pastedText = clip?.getData("text/plain") ?? "";
        if (partLinkPaste && pastedText.includes("[[") && pasteBlockLink(view, pastedText, partLinkPaste())) {
          e.preventDefault();
          return true;
        }
        // Paste-over-selection: if the clipboard is a bare URL and text is
        // selected, wrap the selection as a [text](url) markdown link
        // instead of replacing it. Mirrors the iA Writer / VS Code behaviour.
        const { from, to } = view.state.selection.main;
        if (from === to) return false;
        const pasted = clip?.getData("text/plain")?.trim() ?? "";
        if (!pasted || /\s/.test(pasted) || !isHttpUrl(pasted)) return false;
        e.preventDefault();
        const sel = view.state.doc.sliceString(from, to);
        const link = `[${sel}](${pasted})`;
        dispatchUserEdit(view, {
          changes: { from, to, insert: link },
          selection: { anchor: from + link.length },
        });
        view.focus();
        return true;
      },
    }),
  ];

  return [drawing, caretInText, options.host ?? [], keys];
}
