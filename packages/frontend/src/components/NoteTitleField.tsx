import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { TextArea } from "./ui";
import { useT } from "../lib/i18n";
import { isPlaceholderTitle, untitledTitle } from "../lib/noteLabel";
import { observeSize } from "../lib/observeSize";

/** As tall as its text, so no line of it is hidden. */
function fitHeight(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/** A note's title as a field: it wraps onto more lines as it grows (never one clipped line) and takes no line breaks.
 *  Saving is the host's (lib/data drafts); the host also ends the rename when focus leaves (useTitleRename `settled`). */
export default function NoteTitleField({ fieldRef, noteId, layout, value, readOnly, onType, onKeyDown }: {
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  /** The note this field shows now, on the element itself: what was typed before a new note opened is written into the
   *  field only while it shows that note (lib/typingHold). */
  noteId?: string;
  /** Changes when the host's layout changes the field's text size, so its height is measured again. */
  layout?: unknown;
  value: string;
  readOnly: boolean;
  onType: (title: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const t = useT();
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = fieldRef ?? own;
  const shown = isPlaceholderTitle(value) ? "" : value;
  useLayoutEffect(() => { if (ref.current) fitHeight(ref.current); }, [ref, shown, layout]);
  // The same title takes other lines when its pane gets narrower or wider (a panel opened, a split dragged). A frame later: the height
  // set here is a resize of its own, and one made inside the observer's call is reported as an error of the page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth, frame = 0;
    const stop = observeSize(el, () => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitHeight(el));
    });
    return () => { stop(); cancelAnimationFrame(frame); };
  }, [ref]);
  return (
    <TextArea ref={ref} data-note-id={noteId} className="obsidian-title-input" rows={1} value={shown} readOnly={readOnly}
      onChange={(event) => onType(event.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={onKeyDown} placeholder={untitledTitle()} aria-label={t("Note title")} />
  );
}
