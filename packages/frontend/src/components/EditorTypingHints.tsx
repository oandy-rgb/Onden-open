import { useCallback, useRef, useState, type ReactNode, type RefObject } from "react";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import HashtagScopeHint, { TagGroupsHint } from "./HashtagScopeHint";
import { hashtagScopeHintAt, hashtagToScope, type HashtagScopeHint as HashtagScopeHintRange } from "../lib/hashtagScopeHint";
import { popupBlockedAt } from "../lib/editorCompletion";
import { changeOrigin } from "../lib/editorChangeOrigin";
import { docString } from "../lib/editorDocText";
import { caretPoint, type CaretPoint } from "../lib/popoverPoint";
import { useHintOnce } from "../hooks/useHintOnce";
import { useTagGroupsHint } from "../hooks/useTagGroupsHint";
import { useAutoReset } from "../hooks/useTransientFlag";

/** The notes a MarkdownEditor shows beside what this person just typed, each offering one edit: a `#word` that
 *  could be a `{word}`, and a line ending in several `{…}` of which only the last counts. Put `extension` in the
 *  view and render `element`. */
export function useEditorTypingHints(viewRef: RefObject<EditorView | null>, readOnly: boolean): { extension: Extension; element: ReactNode } {
  // The one-time "#word → {word}" note (lib/hashtagScopeHint): shown at most
  // once per account, so it is marked seen when it appears, not when closed.
  const [hashtagHint, setHashtagHint] = useState<(HashtagScopeHintRange & { at: CaretPoint }) | null>(null);
  const hashtagHintOnce = useHintOnce("hashtag-to-scope");
  const hashtagHintRef = useRef({ once: hashtagHintOnce, hint: hashtagHint, readOnly });
  hashtagHintRef.current = { once: hashtagHintOnce, hint: hashtagHint, readOnly };
  // A line ending in several `{…}`, of which only the last counts (lib/tagGroupsHint).
  const tagGroups = useTagGroupsHint(viewRef, readOnly);
  // ── Hashtag hint ───────────────────────────────────────────────────────────

  const hashtagHintName = hashtagHint?.name ?? null;
  const trackHashtagHint = useCallback((update: ViewUpdate) => {
    const { once, hint, readOnly: locked } = hashtagHintRef.current;
    if (hint) {
      // Follow the typed word as the text moves; gone or changed → no hint.
      const from = update.changes.mapPos(hint.from, 1), to = update.changes.mapPos(hint.to, -1);
      setHashtagHint(update.state.doc.sliceString(from, to) === `#${hint.name}` ? { ...hint, from, to } : null);
      return;
    }
    const sel = update.state.selection.main;
    if (locked || !once.show || !sel.empty || !update.transactions.some((tr) => tr.isUserEvent("input.type"))) return;
    const found = hashtagScopeHintAt(docString(update.state.doc), sel.head, (pos) => popupBlockedAt(update.state, pos));
    const at = found && caretPoint(update.view, found.to);
    if (!found || !at) return;
    setHashtagHint({ ...found, at });
    once.markSeen();
  }, []);

  const applyHashtagHint = useCallback(() => {
    const view = viewRef.current;
    const hint = hashtagHintRef.current.hint;
    setHashtagHint(null);
    if (!view || !hint || view.state.doc.sliceString(hint.from, hint.to) !== `#${hint.name}`) return;
    const doc = view.state.doc.toString();
    const next = hashtagToScope(doc, hint);
    // One change from the first differing character to the last, so undo is one step.
    let start = 0;
    while (start < doc.length && start < next.length && doc[start] === next[start]) start++;
    let endOld = doc.length, endNew = next.length;
    while (endOld > start && endNew > start && doc[endOld - 1] === next[endNew - 1]) { endOld--; endNew--; }
    view.dispatch({ changes: { from: start, to: endOld, insert: next.slice(start, endNew) }, userEvent: "input.complete" });
  }, [viewRef]);

  useAutoReset(hashtagHintName, () => setHashtagHint(null), 12_000);

  const [extension] = useState<Extension>(() => EditorView.updateListener.of((update) => {
    const origin = changeOrigin(update);
    if (update.docChanged && origin === "person") trackHashtagHint(update);
    tagGroups.track(update, origin === "person");
  }));

  const element = (
    <>
      {hashtagHint && (
        <HashtagScopeHint name={hashtagHint.name} at={hashtagHint.at}
          onApply={applyHashtagHint} onClose={() => setHashtagHint(null)} />
      )}
      {tagGroups.hint && (
        <TagGroupsHint merged={tagGroups.hint.merged} at={tagGroups.hint.at} onApply={tagGroups.apply} onClose={tagGroups.close} />
      )}
    </>
  );

  return { extension, element };
}
