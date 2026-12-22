import type { ReactNode } from "react";
import { useT } from "../lib/i18n";
import { Chip, CloseButton, Popover, useInlinePopover, Pressable } from "./ui";
import type { CaretPoint } from "../lib/popoverPoint";
import "./HashtagScopeHint.css";

type HintProps = {
  /** Under the text the note is about (lib/popoverPoint caretPoint): it stays off the line being typed in. */
  at: CaretPoint;
  onApply: () => void;
  onClose: () => void;
};

/** A note the editor floats beside typed text, with one thing to press. It moves no text, and neither appearing
 *  nor pointer-down takes focus, so typing goes on; Esc or a press elsewhere dismisses it. */
function EditorNote({ at, label, title, tip, action, onApply, onClose }: HintProps & { label: string; title: ReactNode; tip: string; action: string }) {
  const pop = useInlinePopover({ open: true, onClose, at });
  return (
    <Popover popover={pop} label={label} role="status" className="hashtag-hint">
      <span className="hashtag-hint-body">
        <span className="hashtag-hint-text">{title}</span>
        <span className="hashtag-hint-tip">{tip}</span>
      </span>
      <Pressable type="button" className="hashtag-hint-apply" onClick={onApply}>
        {action}
      </Pressable>
      <CloseButton size="sm" onClick={onClose} />
    </Popover>
  );
}

/** The one-time note beside a typed `#word` (the tag name, without the `#`): offers to tag the paragraph with that
 *  word instead (lib/hashtagScopeHint). */
export default function HashtagScopeHint({ name, ...rest }: HintProps & { name: string }) {
  const t = useT();
  return (
    <EditorNote {...rest} label={t("Tag this paragraph?")} tip={t("Next time, type { to tag a paragraph.")} action={t("Add tag")}
      title={<>{t("Tag this paragraph?")} <Chip tone="accent">{name}</Chip></>} />
  );
}

/** The note beside a line ending in several `{…}` (lib/tagGroupsHint): says which counts and offers `merged`, the
 *  one group they would become. */
export function TagGroupsHint({ merged, ...rest }: HintProps & { merged: string }) {
  const t = useT();
  const title = t("Only the last group counts as tags");
  return (
    <EditorNote {...rest} label={title} title={title} tip={t("For several tags, write one group: {group}", { group: merged })}
      action={t("Merge into one")} />
  );
}
