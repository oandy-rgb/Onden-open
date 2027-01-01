import type { LucideIcon } from "lucide-react";
import { Pressable } from "./ui";

type Props = {
  Icon: LucideIcon;
  /** What the icon stands for ("Links to this note"): said on hover and to a screen reader, not written out. */
  name: string;
  text: string;
  /** A small word at the row's end. */
  aside?: string;
  /** Without it the row only says something. */
  onPress?: () => void;
  /** The row opens and closes something under it. */
  expanded?: boolean;
};

/** One row of 「有關」 (NoteMargin): an icon and a name. */
export function NoteMarginRow({ Icon, name, text, aside, onPress, expanded }: Props) {
  const inside = (
    <>
      <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
      <span className="note-margin-name">{text}</span>
      {aside && <span className="note-margin-aside">{aside}</span>}
    </>
  );
  return onPress
    ? <Pressable className="note-margin-row phone-list-text" title={name === text ? undefined : name} aria-expanded={expanded} onClick={onPress}>{inside}</Pressable>
    : <div className="note-margin-row phone-list-text" title={name}>{inside}</div>;
}
