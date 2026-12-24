import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { TextArea } from "./ui";
import { useT } from "../lib/i18n";
import { isPlaceholderTitle, untitledTitle } from "../lib/noteLabel";

/** A note's title as a field: it wraps onto more lines as it grows (never one clipped line) and takes no line breaks.
 *  Saving is the host's (lib/data drafts); the host also ends the rename when focus leaves (useTitleRename `settled`). */
export default function NoteTitleField({ fieldRef, layout, value, readOnly, onType, onKeyDown }: {
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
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
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, shown, layout]);
  return (
    <TextArea ref={ref} className="obsidian-title-input" rows={1} value={shown} readOnly={readOnly}
      onChange={(event) => onType(event.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={onKeyDown} placeholder={untitledTitle()} aria-label={t("Note title")} />
  );
}
