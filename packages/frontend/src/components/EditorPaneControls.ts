import { useEffect, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { publishCaret, registerEditorControls } from "../lib/editorCaretStore";
import { revealFolded } from "../lib/editorFold";
import { changedSpan } from "../lib/changedSpan";

/** A MarkdownEditor as the panes beside it see it (lib/editorCaretStore): while it shows a note, they can read where
 *  its caret is, scroll it, move the caret, and change its text as one undoable edit. Put the returned extension in
 *  the view (it reports the caret), and call this hook before the effect that creates the view. */
export function useEditorPaneControls(viewRef: RefObject<EditorView | null>, nodeKeyRef: RefObject<string | undefined>, nodeKey: string | undefined): Extension {
  useEffect(() => {
    if (!nodeKey) return;
    registerEditorControls(nodeKey, {
      scrollTo: (offset) => {
        const v = viewRef.current;
        if (!v) return;
        const at = Math.min(Math.max(offset, 0), v.state.doc.length);
        revealFolded(v, at);
        v.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 16 }) });
      },
      focusAt: (offset) => {
        const v = viewRef.current;
        if (!v) return;
        const anchor = Math.min(Math.max(offset, 0), v.state.doc.length);
        revealFolded(v, anchor);
        v.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
        v.focus();
      },
      placeCaret: (offset) => {
        const v = viewRef.current;
        if (!v) return;
        v.dispatch({ selection: { anchor: Math.min(Math.max(offset, 0), v.state.doc.length) } });
      },
      replaceText: (change) => {
        const v = viewRef.current;
        if (!v) return;
        const before = v.state.doc.toString();
        const after = change(before);
        // Only the stretch that differs is replaced, so the caret and the folds elsewhere stay and one Ctrl+Z puts it back.
        if (after === before) return;
        const { from: start, to } = changedSpan(before, after);
        const end = before.length - to;
        v.dispatch({ changes: { from: start, to: before.length - end, insert: after.slice(start, after.length - end) }, userEvent: "input" });
      },
    });
    const main = viewRef.current?.state.selection.main;
    publishCaret(nodeKey, { from: main?.from ?? 0, head: main?.head ?? 0 });
    return () => { registerEditorControls(nodeKey, null); publishCaret(nodeKey, null); };
  }, [nodeKey, viewRef]);

  const [extension] = useState<Extension>(() => EditorView.updateListener.of((update) => {
    if ((update.docChanged || update.selectionSet) && nodeKeyRef.current) {
      const { from, head } = update.state.selection.main;
      publishCaret(nodeKeyRef.current, { from, head });
    }
  }));
  return extension;
}
