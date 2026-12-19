import { EditorView } from "@codemirror/view";
import { charUnder, linkAt, previewKey, previewTargetOf, type LinkFollowEnv, type PreviewTarget } from "./editorLinkFollow";

// The editor's side of the link hover preview (lib/linkHoverPreview holds the rules, components/LinkHoverPreview the
// window): which link a mouse or pen is over, and where it is on screen. Only a `[[note link]]` that leads to another
// note counts (previewTargetOf, the same reading as following it); a link whose text the caret is in, or that an IME is
// composing, is being written and shows nothing.

/** A link's place on screen (viewport pixels): its first line, where the window hangs. */
type AnchorRect = { left: number; right: number; top: number; bottom: number };
export type HoverTarget = { preview: PreviewTarget; rect: AnchorRect };

/** What the editor tells the preview: the same three things the reading view's links do. */
export type LinkHoverSink = {
  over(e: PointerEvent, link: { key: string; target: HoverTarget }): void;
  leave(e: PointerEvent): void;
  press(e: PointerEvent): void;
  /** Typing: whatever is showing is out of date. (Scrolling closes the window from its own side: components/LinkHoverPreview.) */
  dismiss(): void;
};

export function editorLinkHover(env: LinkFollowEnv, sink: () => LinkHoverSink | null): import("@codemirror/state").Extension {
  let over = false;
  const hit = (view: EditorView, e: PointerEvent) => {
    const pos = charUnder(view, e.clientX, e.clientY);
    const link = pos === null ? null : linkAt(view.state, pos);
    if (!link || link.kind !== "wikilink" || view.composing) return null;
    const head = view.state.selection.main;
    if (view.hasFocus && head.from <= link.to && head.to >= link.from) return null; // being edited
    const preview = previewTargetOf(link, env);
    if (!preview) return null;
    const start = view.coordsAtPos(link.from), end = view.coordsAtPos(link.to, -1);
    if (!start) return null;
    const sameLine = !!end && Math.abs(end.top - start.top) < 2;
    const rect = { left: start.left, right: sameLine ? end.right : start.right, top: start.top, bottom: start.bottom };
    return { key: `${previewKey(preview)}@${link.from}`, target: { preview, rect } };
  };
  const move = (e: PointerEvent, view: EditorView) => {
    const s = sink();
    if (!s || (e.pointerType !== "mouse" && e.pointerType !== "pen")) return false;
    const link = hit(view, e);
    if (link) { over = true; s.over(e, link); } else if (over) { over = false; s.leave(e); }
    return false;
  };
  return EditorView.domEventHandlers({
    pointermove: move,
    pointerleave(e) { if (over) { over = false; sink()?.leave(e); } return false; },
    pointerdown(e) { sink()?.press(e); return false; },
    keydown() { over = false; sink()?.dismiss(); return false; },
  });
}
