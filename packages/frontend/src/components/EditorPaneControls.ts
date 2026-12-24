import { useEffect, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { publishCaret, registerEditorControls } from "../lib/editorCaretStore";
import { revealFolded } from "../lib/editorFold";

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
        let start = 0;
        while (start < before.length && start < after.length && before[start] === after[start]) start++;
        let end = 0;
        while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
        if (start === before.length && start === after.length) return;
        // Not between the two halves of a character written as a surrogate pair (an emoji).
        const high = (c: number) => c >= 0xd800 && c <= 0xdbff;
        if (start > 0 && high(before.charCodeAt(start - 1))) start--;
        if (end > 0 && high(before.charCodeAt(before.length - end - 1))) end--;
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
