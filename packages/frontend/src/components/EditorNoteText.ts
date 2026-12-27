import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { Transaction, type Extension } from "@codemirror/state";
import { closeSearchPanel, searchPanelOpen, setSearchQuery, SearchQuery } from "@codemirror/search";
import { changedSpan } from "../lib/changedSpan";
import { changeOrigin, ExternalSync } from "../lib/editorChangeOrigin";
import { composingEnded, composingField } from "../lib/editorComposing";
import { carriedInUpdate } from "../lib/editorAnchors";
import { blockMoved } from "../lib/editorBlockMove";
import { recordEditorUpdate, resetEditorChanges } from "../lib/editorChangeLog";
import { docString } from "../lib/editorDocText";
import { revealFirstMatch, revealRange } from "../lib/editorFind";
import { applyFoldMarks } from "../lib/editorFold";
import { loadFoldMarks } from "../lib/editorFoldStore";
import { parseCaret, takePendingCursor } from "../lib/cursorHandoff";
import { noteEditorHistory, restartNoteEditorHistory } from "../lib/noteEditorCore";
import { takePendingFind } from "../lib/findInNote";
import { isCoarsePointer } from "../lib/mediaQuery";
import { caretMayScroll } from "../lib/pageScrollRestore";
import { SESSION_KEYS, readSession, writeSession } from "../lib/sessionPrefs";
import { PaneReading } from "../hooks/usePageScrollRestore";
import { useAfterRenderRef } from "../hooks/useAfterRenderRef";

/** The note text a MarkdownEditor holds, as against the text its host holds.
 *
 *  - What this person (or a live-editing room) changes goes to `onChange`; text given to the editor does not.
 *  - A `value` that moves is put into the editor as an edit that undo does not reach. During an IME composition it
 *    waits for the composition's end; in a live-editing room (`enterRoom(true)`) it is not pushed at all.
 *  - Another `nodeKey` replaces the text and starts the undo history over. Once that note's text is in, its folds,
 *    last caret (or a pending jump) and searched words are put back.
 *
 *  `extension` and `history()` go into the view when it is created; call this hook after the effect that creates it.
 *  `history()` is the undo history an editor left on this reading place for exactly this text. Call it while creating
 *  the view, never during a render: the editor being replaced writes it as it unmounts, in the same commit. */
export function useEditorNoteText({ viewRef, nodeKeyRef, nodeKey, value, onChange, onComposingChange }: {
  viewRef: RefObject<EditorView | null>;
  /** The note the editor shows, as of the last committed render. */
  nodeKeyRef: RefObject<string | undefined>;
  nodeKey: string | undefined;
  value: string;
  onChange: (v: string) => void;
  /** An IME composition opened (true) or closed (false) in this editor. */
  onComposingChange?: (composing: boolean, owner: symbol) => void;
}): { extension: Extension; history: () => unknown; enterRoom: (inRoom: boolean) => void } {
  // The note the editor's text (and its undo history) belongs to.
  const shownKeyRef = useRef(nodeKey);
  const valueSeenRef = useRef(value);
  const textIsCarried = useRef(false);
  /** The note whose last caret has been put back for this visit (the restore effect below), or that the person has
   *  typed in since it was shown: either way the caret is where it should be, and the restore must not run again. */
  const restoredForRef = useRef<string | null>(null);
  const place = useContext(PaneReading);
  useLayoutEffect(() => {
    if (!place || !nodeKey) return;
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the view as it is when the editor leaves
      const state = viewRef.current?.state;
      if (!state) return;
      const { anchor, head } = state.selection.main;
      place.selection = { anchor, head };
      place.undo = { doc: state.doc.toString(), history: noteEditorHistory(state) };
    };
  }, [place, nodeKey, viewRef]);
  const carriedTextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [carriedSettled, setCarriedSettled] = useState(0);
  useEffect(() => () => { if (carriedTextTimer.current) clearTimeout(carriedTextTimer.current); }, []);
  const onChangeRef = useAfterRenderRef(onChange);
  const onComposingChangeRef = useRef(onComposingChange);
  onComposingChangeRef.current = onComposingChange;
  const collabOnRef = useRef(false);
  const enterRoom = useCallback((inRoom: boolean) => { collabOnRef.current = inRoom; }, []);
  // An outside text that arrived during an IME composition, waiting for its end; `compositionEnds` re-runs the sync.
  const outsideWaiting = useRef(false);
  const [compositionEnds, setCompositionEnds] = useState(0);
  // The note whose saved folds the editor last applied (see the restore effect).
  const foldsAppliedFor = useRef<string | undefined>(undefined);

  const [extension] = useState<Extension>(() => {
    const compositionOwner = Symbol();
    return [
      ViewPlugin.define((view) => {
        if (nodeKeyRef.current) resetEditorChanges(nodeKeyRef.current);
        return {
          // A composition the editor goes away in never sends its end: the host must not keep waiting for it.
          destroy() { if (view.state.field(composingField, false)) onComposingChangeRef.current?.(false, compositionOwner); },
        };
      }),
      EditorView.updateListener.of((update) => {
        const wasComposing = update.startState.field(composingField, false) === true;
        if (wasComposing !== (update.state.field(composingField, false) === true)) onComposingChangeRef.current?.(!wasComposing, compositionOwner);
        if (composingEnded(update) && outsideWaiting.current) setCompositionEnds((n) => n + 1);
        const origin = changeOrigin(update);
        const external = origin === "sync";
        if (update.docChanged && nodeKeyRef.current) {
          // A move is one transaction of its own (lib/editorBlockMove).
          const move = update.transactions.length === 1 ? update.transactions[0]!.annotation(blockMoved) : undefined;
          recordEditorUpdate(nodeKeyRef.current, update.changes, { external, carried: carriedInUpdate(update), move });
        }
        if (update.docChanged && !external) {
          // The person typed: the caret is theirs. An empty note (a new one) had nothing to restore a caret into,
          // so the restore was still waiting for "the body" — and took the first key for it: it put the caret
          // back with a second transaction, which closed the list that key had just opened (`/` in a new note).
          onChangeRef.current(docString(update.state.doc));
          if (origin === "person" && nodeKeyRef.current) restoredForRef.current = nodeKeyRef.current;
        }
        // G5: live cursor stash. Writes the current selection main range
        // to sessionStorage so BuilderApp's save handler can pull it
        // into the PATCH cursor_state field. Cheap (sync write to ~32
        // bytes); no debounce needed for a single-key sessionStorage.
        // ExternalSync transactions are NOT the user moving the caret —
        // the mount-time body swap carries selection 0 and would clobber
        // the stash the P0-2 restore is about to read.
        const shownNote = nodeKeyRef.current;
        if ((update.docChanged || update.selectionSet) && !external && shownNote) {
          const sel = update.state.selection.main;
          writeSession(SESSION_KEYS.cursor(shownNote), JSON.stringify({ anchor: sel.anchor, head: sel.head }));
        }
      }),
    ];
  });

  // Sync the text from outside: a save's reflection, a remote edit, a restore,
  // or another note. None of these is an edit the user can undo.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const switched = shownKeyRef.current !== nodeKey;
    // In a live-editing room the editor's text is the room's and reaches the host through onChange: pushing the host's text
    // back could land between two remote updates and undo one of them.
    if (collabOnRef.current && !switched) return;
    shownKeyRef.current = nodeKey;
    const valueMoved = valueSeenRef.current !== value;
    valueSeenRef.current = value;
    // A new id with the previous note's text unchanged: the host has not handed over this note's text yet
    // (its draft resets in an ancestor effect, after this one). The folds, caret and search position below
    // wait for it; the timer is for two notes whose text is identical, where no other render comes.
    if (carriedTextTimer.current) { clearTimeout(carriedTextTimer.current); carriedTextTimer.current = null; }
    textIsCarried.current = switched && !valueMoved;
    if (textIsCarried.current) {
      carriedTextTimer.current = setTimeout(() => { textIsCarried.current = false; setCarriedSettled((n) => n + 1); }, 250);
    }
    // The same string the editor last handed out (lib/editorDocText) when `value` is its own echo: compared at once.
    const cur = docString(view.state.doc);
    if (switched) {
      // Another note: its text replaces this one and the undo history starts
      // over, so undo can never bring the previous note's text into this one.
      // The caret is clamped here; the nav-position effect below restores it.
      if (cur !== value) {
        const sel = view.state.selection.main;
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: value },
          selection: { anchor: Math.min(sel.anchor, value.length), head: Math.min(sel.head, value.length) },
          annotations: [ExternalSync.of(true), Transaction.addToHistory.of(false)],
        });
      }
      restartNoteEditorHistory(view);
      return;
    }
    if (cur === value) { outsideWaiting.current = false; return; }
    // An IME is composing: replacing text now cuts the composition (the candidate is lost or lands in the wrong
    // place). The text waits; the composition's end re-runs this effect (compositionEnds) and the newest `value`
    // is applied by the same replacement below. Not a timer: the end is the browser's compositionend.
    if (view.composing || view.state.field(composingField, false)) { outsideWaiting.current = true; return; }
    outsideWaiting.current = false;
    // The same note changed elsewhere: replace only the span that differs, so
    // the caret and the undo history map through it instead of collapsing to
    // a whole-document replace (which made undo/redo jump to stale text).
    view.dispatch({
      changes: changedSpan(cur, value),
      annotations: [ExternalSync.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value, nodeKey, compositionEnds, viewRef]);

  // The headings this device folded in the note, put back once its text is in
  // (after the sync above, so they are matched against this note's text).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || foldsAppliedFor.current === nodeKey || textIsCarried.current) return;
    if (view.state.doc.length > 0) foldsAppliedFor.current = nodeKey;
    applyFoldMarks(view, loadFoldMarks(nodeKey));
  }, [value, nodeKey, carriedSettled, viewRef]);

  // Another note starts without the previous note's find panel and marks.
  // Words from the Ctrl+K search that opened this note: scroll to the first
  // hit and mark it briefly (one-shot; the next Ctrl+F is pre-filled with them).
  const findShownKeyRef = useRef(nodeKey);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (findShownKeyRef.current !== nodeKey) {
      findShownKeyRef.current = nodeKey;
      if (searchPanelOpen(view.state)) closeSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
    }
    if (!nodeKey || view.state.doc.length === 0 || textIsCarried.current) return;
    const words = takePendingFind(nodeKey);
    if (words) revealFirstMatch(view, words);
  }, [nodeKey, value, carriedSettled, viewRef]);

  // P0-2 nav-position: restore this node's last caret on mount AND node
  // switch (the editor never remounts — a `?node=` change only swaps props).
  // Priority: the pendingCursor restore-handoff (G5 — previously read only on
  // mount, so it silently never fired for an already-mounted editor), then
  // the live cursor stash written on every selection change. Net effect:
  // reload, back/forward, and switching notes all land where you left off,
  // scrolled into view, instead of jumping to the top.
  // Declared AFTER the value-sync effect: effects run in order, so the doc
  // for the new node is already in place when we clamp + apply.
  // One restore per node VISIT, and only once the real body is in the doc:
  // on a cold boot the editor can mount before the draft seeds (store-driven
  // drafts arrive via a parent effect), and a restore applied to that empty
  // doc clamps the caret to 0 — the later body swap then PRESERVES position 0
  // (by design, see the value-sync effect) and the note opens at the top.
  // (The person's own first edit also settles the visit: see the update listener above.)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !nodeKey) return;
    if (view.state.doc.length === 0 || textIsCarried.current) return; // body not seeded yet — wait
    // pendingCursor is a one-shot navigation SIGNAL (a backlink/mention jump) and
    // must be honored even on a repeat visit to an already-restored node — the
    // once-per-nodeKey guard only governs the PASSIVE last-caret restore.
    const jump = takePendingCursor(nodeKey);
    if (!jump && restoredForRef.current === nodeKey) return;
    restoredForRef.current = nodeKey;
    const sel = jump ?? (place ? place.selection ?? { anchor: 0, head: 0 } : parseCaret(readSession(SESSION_KEYS.cursor(nodeKey))));
    if (sel) {
      // Clamp to current doc length in case the body changed since the stash.
      const docLen = view.state.doc.length;
      const anchor = Math.min(Math.max(0, sel.anchor), docLen);
      const head = Math.min(Math.max(0, sel.head), docLen);
      if (jump) {
        // A jump to where another note mentions this one (one-shot): the caret
        // lands at the mention and the mention flashes, instead of being
        // selected. On a phone, focusing the editor with a range selected let
        // the browser move the anchor to the top, so everything from the first
        // line to the link came out selected (2026-11-02); and a finger that
        // only wanted to look gets no keyboard. A mouse keeps the focus (G5).
        view.dispatch({ selection: { anchor }, annotations: ExternalSync.of(true) });
        revealRange(view, { from: anchor, to: head });
        if (!isCoarsePointer()) view.focus();
      } else {
        // A plain position restore must NOT steal focus. Like the body swap, it is not the person moving the caret
        // (ExternalSync): it closes no list and does not overwrite the stash it was read from.
        // The caret comes back either way. Whether the page follows it is lib/pageScrollRestore's answer (not after
        // Back put the page's own position back, nor once the person has moved); a split pane never scrolls the page.
        view.dispatch({
          selection: { anchor, head },
          ...(!place && caretMayScroll(nodeKey) ? { effects: EditorView.scrollIntoView(head, { y: "center" }) } : {}),
          annotations: ExternalSync.of(true),
        });
      }
    }
  }, [nodeKey, value, carriedSettled, place, viewRef]);

  return { extension, history: () => (place?.undo?.doc === value ? place.undo.history : undefined), enterRoom };
}
