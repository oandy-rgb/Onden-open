// A place in the editor's text held while something is waited for (an upload, a picker, a request), then written to.
import { Annotation, type EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { RefObject } from "react";
import { dispatchUserEdit } from "./editorFormat";

/** Marks the write itself, which is not the person typing: another place held at the same point moves after it. */
const lateWrite = Annotation.define<boolean>();

export type LateSpot = {
  /** The note the place was held in. */
  readonly note: string | undefined;
  /** Put `insert` over the held text. "written": done, and the place is now just after it (so the next one of a batch
   *  follows). "changed": that note is shown, but the held text is not what it was, or the note was left in between
   *  and the place means nothing any more. "gone": the editor no longer shows that note. Only "written" writes.
   *  The caret goes after the insert if the person has not moved or typed since, or is still at the place. */
  write(insert: string | ((state: EditorState, to: number) => string)): "written" | "changed" | "gone";
  /** Stop following the place. */
  release(): void;
};

/** The held places of one editor. `extension` follows them through every change; put it in the view. A place is
 *  where the text around it went, and what is typed at it while waiting stays after it. */
export function createLateSpots(viewRef: RefObject<EditorView | null>, noteRef: RefObject<string | undefined>) {
  type Held = { note: string | undefined; from: number; to: number; acted: boolean; lost: boolean };
  const held = new Set<Held>();
  const extension: Extension = EditorView.updateListener.of((update) => {
    const late = update.transactions.some((tr) => tr.annotation(lateWrite));
    const acted = !late && update.transactions.some((tr) =>
      ["select", "input", "delete", "move", "undo", "redo"].some((event) => tr.isUserEvent(event)));
    for (const spot of held) {
      // Another note's text replaced this one: nothing maps through that.
      if (noteRef.current !== spot.note) spot.lost = true;
      spot.acted ||= acted;
      if (!update.docChanged) continue;
      const point = spot.from === spot.to;
      const from = update.changes.mapPos(spot.from, point && !late ? -1 : 1);
      spot.to = point ? from : Math.max(from, update.changes.mapPos(spot.to, -1));
      spot.from = from;
    }
  });
  /** Hold `from`–`to` of the text now shown (`to` left out: a point to insert at). */
  const hold = (from: number, to = from): LateSpot => {
    const text = viewRef.current?.state.sliceDoc(from, to) ?? "";
    const spot: Held = { note: noteRef.current, from, to, acted: false, lost: false };
    let expected = text;
    held.add(spot);
    return {
      note: spot.note,
      write(insert) {
        const view = viewRef.current;
        if (!view || noteRef.current !== spot.note) return "gone";
        if (spot.lost || view.state.sliceDoc(spot.from, spot.to) !== expected) return "changed";
        const added = typeof insert === "string" ? insert : insert(view.state, spot.to);
        const end = spot.from + added.length;
        const follow = !spot.acted || view.state.selection.main.head === spot.to;
        dispatchUserEdit(view, {
          changes: { from: spot.from, to: spot.to, insert: added },
          ...(follow ? { selection: { anchor: end } } : {}),
          annotations: lateWrite.of(true),
        });
        spot.from = spot.to = end;
        spot.acted = !follow;
        expected = "";
        return "written";
      },
      release() { held.delete(spot); },
    };
  };
  return { extension, hold };
}
