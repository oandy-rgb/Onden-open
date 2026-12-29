import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { EditorView, type Command } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { ChevronDown } from "lucide-react";
import { useT } from "../lib/i18n";
import { changeOrigin } from "../lib/editorChangeOrigin";
import { movableAt } from "../lib/editorBlockMove";
import { blockGrip } from "../lib/editorBlockGrip";
import { canBecomeTask } from "../lib/editorBlocks";
import { hasParagraphAt, startWikilink } from "../lib/editorParagraphActions";
import { activeFormats, insertLink, toggleHeading, toggleLinePrefix, toggleWrap } from "../lib/editorFormat";
import { selectionBubblePosition } from "../lib/selectionBubble";
import { afterPause } from "../lib/afterPause";
import { activeElement } from "../lib/documentAccess";
import { onWindow } from "../lib/globalEvents";
import { COARSE_POINTER_QUERY, useHasTouchScreen, useIsMobile, useMediaQuery } from "../hooks/useIsMobile";
import { useEditorKeyboard } from "../hooks/useEditorKeyboard";
import { useBlockChildNote } from "../hooks/useBlockChildNote";
import { useBlockHistory } from "./useBlockHistory";
import { confirmDialog } from "./ConfirmDialog";
import { keepFocus, Pressable, layerClass, type PopoverPoint } from "./ui";
import SelectionToolbar from "./SelectionToolbar";
import ToolbarRow, { type ToolSpecs } from "./ToolbarRow";
import { useParagraphPanels, type ParagraphExtras, type ParagraphMenuProps, type ParagraphSpan } from "./ParagraphMenu";
import { ParagraphHandle } from "./ParagraphHandle";
import type { useEditorLateInserts } from "./EditorLateInserts";

type ToolbarState = PopoverPoint & {
  selFrom: number;
  selTo: number;
};

/** How long the caret must rest before the phone bar re-reads what the paragraph under it offers. */
const CARET_OFFERS_PAUSE_MS = 250;

/** The bars and menus a MarkdownEditor offers around its text: the floating selection bar (mouse), the bar on the
 *  keyboard (phone and touch, selection or not), the handle beside each paragraph, and the paragraph's menu and
 *  history. Which of them shows, where, and when it closes is all decided here.
 *
 *  Put `extension` in the view, attach `wrapRef` to the element around the view, render the four elements, and call
 *  this hook after the effect that creates the view (the keyboard watch needs one). */
export function useEditorToolbars({ viewRef, nodeKey, readOnly, onOpenNoteHistory, inserts, menu }: {
  viewRef: RefObject<EditorView | null>;
  nodeKey: string | undefined;
  readOnly: boolean;
  onOpenNoteHistory?: (versionId: string | null) => void;
  /** Where the task and file buttons go. */
  inserts: Pick<ReturnType<typeof useEditorLateInserts>, "canPromoteTask" | "promoteTask" | "promoteTaskAtCaret" | "pickAndInsertMedia">;
  /** What the paragraph menu offers. */
  menu: Pick<ParagraphMenuProps, "noteTitle" | "tags" | "functions" | "handToAi" | "onImportModuleTag">;
}): {
  extension: Extension;
  wrapRef: RefObject<HTMLDivElement | null>;
  beside: ReactNode;
  historySheet: ReactNode;
  bar: ReactNode;
  floating: ReactNode;
  /** Close the floating selection bar (the text was changed by a shortcut). */
  close: () => void;
  /** The checkbox → task shortcut; false when the caret's line has no box to make a task of. */
  promoteTaskAtCaret: Command;
  /** 「展開回內文」 for an embedded child note, or undefined when it can't be. */
  expandEmbeddedNote: ReturnType<typeof useBlockChildNote>["expandEntry"];
} {
  const t = useT();
  const { noteTitle, tags, functions, handToAi, onImportModuleTag } = menu;
  const { promoteTask } = inserts;
  const [toolbar,  setToolbar]  = useState<ToolbarState | null>(null);
  // Mobile above-keyboard formatting toolbar (pillar 2 of the two-axis mobile
  // nav). Headings/bold/lists/checkbox are painful to hand-type on a phone; this
  // bar sits pinned to the top of the on-screen keyboard while the editor is
  // focused (useVirtualKeyboard below).
  const [editorFocused, setEditorFocused] = useState(false);
  // The ¶ menu or "# Tag" picker is open: focus is in it, not the editor, and the bar must stay.
  const [paragraphOpen, setParagraphOpen] = useState(false);
  // What the phone bar's paragraph buttons offer at the caret, as a key: a change re-draws the bar.
  const [, setCaretOffers] = useState("");
  const paragraphExtrasRef = useRef<(from: number) => ParagraphExtras>(() => ({}));
  const caretOffersRef = useRef(afterPause(() => {
    const view = viewRef.current;
    const { from, to, head } = view?.state.selection.main ?? { from: 0, to: 1, head: 0 };
    if (!view || from !== to) return;
    const extras = paragraphExtrasRef.current(head);
    setCaretOffers([hasParagraphAt(view, head), !!extras.onConvertTask, !!extras.blockChild?.expand, !!extras.blockChild?.move, !!movableAt(view, head)].join());
  }, CARET_OFFERS_PAUSE_MS));
  useEffect(() => { const pending = caretOffersRef.current; return () => pending.cancel(); }, []);
  const isMobile = useIsMobile();
  // Touch screens never get the floating selection toolbar: the OS draws its
  // selection handles and cut/copy/paste menu around the selection, and a
  // third bar there covers both. The bottom bar switches to "selection mode"
  // instead (Notion, Bear, Apple Notes). A mouse keeps the floating toolbar.
  const touch = useMediaQuery(COARSE_POINTER_QUERY);
  const touchRef = useRef(touch);
  /** The non-empty selection on a touch screen, with the formats it has. */
  const [touchSel, setTouchSel] = useState<{ from: number; to: number; active: ReadonlySet<string> } | null>(null);
  useLayoutEffect(() => { touchRef.current = touch; }, [touch]);
  // A mouse on a wide screen gets the handle beside each paragraph (`beside` below); every other screen the grip at the
  // caret (lib/editorBlockGrip).
  const mouseHandle = !isMobile && !touch;
  const mouseHandleRef = useRef(mouseHandle);
  useLayoutEffect(() => { mouseHandleRef.current = mouseHandle; }, [mouseHandle]);
  // A selection toolbar (and its half-typed link or new note) belongs to the note it opened on, and to the kind of
  // pointer it was opened with.
  const [openedFor, setOpenedFor] = useState({ nodeKey, touch });
  if (openedFor.nodeKey !== nodeKey || openedFor.touch !== touch) {
    setOpenedFor({ nodeKey, touch });
    setToolbar(null);
    setTouchSel(null);
  }
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // ── Editor helpers ─────────────────────────────────────────────────────────

  // Formatting from the toolbars: one edit (lib/editorFormat), then the editor
  // keeps focus and the selection toolbar closes.
  const wrapAtSel = useCallback((from: number, to: number, before: string, after: string) => {
    const view = viewRef.current;
    if (!view) return;
    // Focus first: the edit then sets the caret (between the marks, when nothing was selected) on a focused editor,
    // and focusing afterwards cannot put the browser's older selection back.
    view.focus();
    toggleWrap(view, from, to, before, after);
    setToolbar(null);
  }, [viewRef]);

  const applyHeading = useCallback((view: EditorView, level: number) => {
    toggleHeading(view, level);
    view.focus();
    setToolbar(null);
  }, []);

  const applyBlockPrefix = useCallback((view: EditorView, prefix: string) => {
    toggleLinePrefix(view, prefix);
    view.focus();
    setToolbar(null);
  }, []);

  // ── Checkbox → task ─────────────────────────────────────────────────────────
  const close = useCallback(() => setToolbar(null), []);
  const convertCheckboxToTask = useCallback((pos: number) => { void promoteTask(pos, close); }, [promoteTask, close]);

  // Hide toolbar on window scroll
  useEffect(() => {
    const h = () => setToolbar(null);
    return onWindow("scroll", h, true);
  }, []);

  // ── Mobile above-keyboard toolbar ───────────────────────────────────────────
  // The bar rides the on-screen keyboard (see useVirtualKeyboard). Android's
  // Back key and iOS's ⌄ close the keyboard WITHOUT blurring the editor, which
  // would strand the bar at the bottom of the screen. Treat a keyboard that
  // closes under a focused editor as leaving the editor: blur it, the bar goes,
  // and the next tap brings both back.
  // Switching keyboards or IME panels can drop the keyboard for a moment, so
  // only a keyboard that stays closed for a moment counts (lib/editorKeyboard).
  // The bar is up while the editor (or a form in the bar) has focus, on a phone
  // layout or any touch screen. Nothing shows while the editor is blurred or
  // read-only, even with text selected: formatting needs the editor, and the
  // OS menu covers copying; a bar there would only cover the note.
  const touchScreen = useHasTouchScreen();
  const writingFocus = (editorFocused || paragraphOpen) && !readOnly;
  const barWanted = (isMobile || touch) && writingFocus;
  /** Leave the editor: blur it, or the bar's form holding focus. */
  const leaveEditor = useCallback(() => {
    const active = activeElement();
    if (active instanceof HTMLElement && barRef.current?.contains(active)) active.blur();
    viewRef.current?.contentDOM.blur();
    setEditorFocused(false);
  }, [viewRef]);
  // lib/editorKeyboard owns the bar's place on the keyboard, the caret's clearance and the room under the last line.
  const keyboard = useEditorKeyboard({ viewRef, barRef, barUp: barWanted, watchScreenKeyboard: touchScreen && !touch && writingFocus, writing: editorFocused && !readOnly, onKeyboardClosed: leaveEditor });
  const barUp = keyboard.barUp;
  // Run a formatting action against the live view, keeping focus (so the keyboard
  // — and this bar — stay up). The button's pointerdown already preventDefaulted
  // the focus steal; we re-focus defensively.
  const runOnView = useCallback((fn: (v: EditorView) => void) => {
    const v = viewRef.current;
    if (!v) return;
    fn(v);
    v.focus();
  }, [viewRef]);

  const applyLink = useCallback((from: number, to: number, url: string) => {
    const view = viewRef.current;
    if (!view) return;
    insertLink(view, from, to, url);
    setToolbar(null);
    view.focus();
  }, [viewRef]);

  // ── Render ─────────────────────────────────────────────────────────────────

  // Mobile toolbar buttons — each reuses an existing formatting helper.
  // `block`/`wrap`/`head` map to applyBlockPrefix/wrapAtSel/applyHeading.
  // A button keeps editor focus by preventDefault on pointerdown (keyboard +
  // bar stay) and acts on click, like the selection bar: a swipe that starts
  // on a button scrolls the bar (the browser cancels the pointer) instead of
  // pressing it.
  const barPress = (run: () => void) => ({ onMouseDown: keepFocus, onClick: run });
  const formatTool = (run: (v: EditorView) => void) => ({ run: () => runOnView(run) });
  const wrapSel = (mark: string) => (v: EditorView) => { const s = v.state.selection.main; wrapAtSel(s.from, s.to, mark, mark); };

  // What the selection toolbar does with the selection [from, to) — the same
  // handlers whether it floats over the text or fills the bottom bar.
  const formatActions = (from: number, to: number) => {
    const v = viewRef.current;
    return {
      onWrap: (before: string, after: string) => wrapAtSel(from, to, before, after),
      onQuote: () => { if (v) applyBlockPrefix(v, "> "); },
      onHeading: (level: 1 | 2 | 3) => { if (v) applyHeading(v, level); },
      onLink: (url: string) => applyLink(from, to, url),
    };
  };
  // What the paragraph the selection starts in offers beyond formatting. One answer for every
  // surface that draws the paragraph tools (the phone bar, the selection bar, the handle's menu):
  // lib/../ParagraphMenu `tools`. `span`: the selected text, for 「變成子筆記」 on a selection.
  const blockHistory = useBlockHistory({ viewRef, nodeKey, readOnly, onOpenNoteHistory });
  const blockChild = useBlockChildNote({ viewRef, nodeKey, readOnly, confirmDialog });
  const paragraphExtras = (from: number, span?: ParagraphSpan) => {
    const v = viewRef.current;
    const entries = blockChild.entries(from);
    return {
      onBlockHistory: blockHistory.open && (() => blockHistory.open!(from)),
      blockChild: span && v ? { move: blockChild.selectionEntry({ ...span, text: v.state.doc.sliceString(span.from, span.to) }), expand: entries.expand } : entries,
      onConvertTask: v && inserts.canPromoteTask && canBecomeTask(v.state, from) ? () => void convertCheckboxToTask(from) : undefined,
    };
  };
  const paragraphMenu = {
    getView: () => viewRef.current, noteTitle, tags, functions, handToAi: handToAi && !readOnly ? handToAi : undefined,
    onOpenChange: setParagraphOpen, extrasAt: paragraphExtras, readOnly, onImportModuleTag,
  };
  const panels = useParagraphPanels(paragraphMenu);
  // The paragraph tools' buttons, drawn on the bar's own surface: the caret's paragraph (the phone bar)
  // or the selection's paragraphs (the bubble and the phone's selection bar). The bar is drawn from the
  // caret, so the editor's update listener re-draws it when the caret moves to a paragraph that offers
  // something else (`setCaretOffers`).
  paragraphExtrasRef.current = paragraphExtras;
  // The selection toolbar's buttons, for the same toolbar whether it floats or fills the bottom bar.
  const selectionActions = (from: number, to: number) => ({
    ...formatActions(from, to),
    paragraphTools: panels.tools({ span: { from, to } }, touch || isMobile ? "top-start" : "bottom-start"),
    panelOpen: paragraphOpen,
    onPanelOpenChange: setParagraphOpen,
  });
  // The phone bar's buttons: the paragraph tools (they open their panels next to the button pressed), then the formats.
  const barTools: ToolSpecs = {
    ...panels.tools(),
    // Types `[[` for the person: the note-link popup opens as if they had.
    wikilink: formatTool(startWikilink),
    // The picker opens from the click (a user gesture iOS accepts).
    insertFile: { run: inserts.pickAndInsertMedia },
    h1: formatTool((v) => applyHeading(v, 1)),
    h2: formatTool((v) => applyHeading(v, 2)),
    bold: formatTool(wrapSel("**")),
    italic: formatTool(wrapSel("*")),
    code: formatTool(wrapSel("`")),
    bullet: formatTool((v) => applyBlockPrefix(v, "- ")),
    number: formatTool((v) => applyBlockPrefix(v, "1. ")),
    task: formatTool((v) => applyBlockPrefix(v, "- [ ] ")),
    quote: formatTool((v) => applyBlockPrefix(v, "> ")),
  };

  const [extension] = useState<Extension>(() => [
    blockGrip(() => !mouseHandleRef.current),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && changeOrigin(update) === "person") setToolbar(null);
      if (touchRef.current) {
        if (update.selectionSet || update.docChanged) {
          const { from, to, head } = update.state.selection.main;
          setTouchSel(from === to ? null : { from, to, active: activeFormats(update.state.doc, from, to, head) });
          // Each of these parses the whole note: once typing pauses, not on every key.
          if (from === to) caretOffersRef.current.schedule(); else caretOffersRef.current.cancel();
        }
      } else if (update.selectionSet && !update.docChanged) {
        const { from, to } = update.state.selection.main;
        if (from !== to) {
          const at = selectionBubblePosition(update.view, from, to);
          if (at) setToolbar({ ...at, selFrom: from, selTo: to });
        } else {
          setToolbar(null);
        }
      }
    }),
    EditorView.domEventHandlers({
      // Mobile toolbar focus tracking. Toolbar buttons preventDefault on
      // pointerdown so tapping one never blurs the editor — so a real blur
      // here means focus genuinely left (keyboard dismissed) → hide the bar.
      // Focus moving into the bar (its link or new-note form) stays "in the editor".
      focus() { setEditorFocused(true); return false; },
      blur(e) {
        if (e.relatedTarget instanceof Node && barRef.current?.contains(e.relatedTarget)) return false;
        setEditorFocused(false);
        return false;
      },
      scroll() { setToolbar(null); return false; },
    }),
  ]);
  const [promoteTaskAtCaret] = useState<Command>(() => (v: EditorView) => inserts.promoteTaskAtCaret(v, close));

  const beside = (
    <>
      {/* A mouse on a wide screen gets the handle beside each paragraph; the phone bar has the same actions as buttons. */}
      {mouseHandle && (
        <ParagraphHandle viewRef={viewRef} wrapRef={wrapRef} readOnly={readOnly}
          menu={{ getView: paragraphMenu.getView, noteTitle, tags, functions, handToAi: paragraphMenu.handToAi, extrasAt: paragraphExtras, onImportModuleTag }} />
      )}
    </>
  );

  const bar = (
    <>
      {barUp && (
        <div ref={barRef} className={`${layerClass.fixed} md-mobile-toolbar${touchSel ? " md-mobile-toolbar--selection" : ""}`}
          data-keyboard-bar role="toolbar" aria-label={t("Formatting")} style={{ "--kb-inset": keyboard.barInset } as CSSProperties}
          onBlur={(e) => {
            // Focus left the bar's form for somewhere other than the editor.
            const next = e.relatedTarget;
            if (next instanceof Node && (barRef.current?.contains(next) || viewRef.current?.contentDOM.contains(next))) return;
            setEditorFocused(false);
          }}>
          {touchSel ? (
            <SelectionToolbar variant="bar" active={touchSel.active} onCancel={() => viewRef.current?.focus()}
              {...selectionActions(touchSel.from, touchSel.to)} />
          ) : (
            <ToolbarRow surface="bar" variant="bar" tools={barTools} onMoreOpenChange={setParagraphOpen} />
          )}
          <Pressable
            type="button"
            className="md-mobile-tool md-mobile-tool--dismiss"
            title={t("Hide keyboard")}
            aria-label={t("Hide keyboard")}
            {...barPress(leaveEditor)}
          >
            <ChevronDown size={20} />
          </Pressable>
        </div>
      )}
    </>
  );

  const floating = (
    <>
      {toolbar && <SelectionToolbar at={toolbar} onDismiss={() => setToolbar(null)} {...selectionActions(toolbar.selFrom, toolbar.selTo)} />}
      {panels.nodes}
    </>
  );

  return {
    extension, wrapRef, beside, historySheet: blockHistory.sheet, bar, floating, close, promoteTaskAtCaret,
    expandEmbeddedNote: blockChild.expandEntry,
  };
}
