import type { DropRefusal, SidebarDropChoice as Choice } from "../hooks/useSidebarDrag";
import { pins } from "../lib/data";
import { t as translate, useT } from "../lib/i18n";
import { serverErrorMessage } from "../lib/serverErrors";
import { displayTitle } from "../lib/noteLabel";
import { Menu, MenuHeading, MenuItem, usePopover } from "./ui";
import "./SidebarDropChoice.css";

// A note let go on another note in the sidebar: two large choices where it was let go —
// 「移到這裡」 (the move; its home changes) and 「也放在這裡」 (a shortcut; the note stays home and
// also shows there). A choice that cannot work is disabled with its reason under it. A menu at the
// point the note was let go (as a row's long-press menu is on a phone), so arrow keys, Enter and Esc
// work and touch rows are tap-sized. The keyboard way to the same two writes is the note menu's
// 「移動到…」 and 「也放在…」.
//
//   {drag.sbDropChoice && <SidebarDropChoice choice={drag.sbDropChoice}
//     onMove={drag.chooseDropMove} onAlso={(place) => void drag.chooseDropAlso(place)} onClose={drag.cancelDropChoice} />}

type Props = {
  choice: Choice;
  onMove: () => void;
  /** Called with the shortcut writer (lib/data pins.pin), which lives in this screen's chunk, not the boot one. */
  onAlso: (place: (noteId: string, parentId: string) => Promise<unknown>) => void;
  onClose: () => void;
};

/** A refusal in the person's words (the placement codes in the server's, lib/serverErrors). */
function refusalWords(refusal: DropRefusal): string {
  if (refusal === "offline") return translate("Needs a connection");
  if (refusal === "already_here") return translate("It is already here");
  return serverErrorMessage(refusal, undefined);
}

export default function SidebarDropChoice({ choice, onMove, onAlso, onClose }: Props) {
  const t = useT();
  const popover = usePopover({ open: true, onClose, at: { x: choice.x, y: choice.y } });
  const title = displayTitle(choice.target.title);
  return (
    <Menu popover={popover} className="sb-drop-choice" label={t("Put “{note}” in “{title}”", { note: displayTitle(choice.node.title), title })}>
      <MenuHeading>{title}</MenuHeading>
      <MenuItem className="sb-drop-choice-item" disabled={!!choice.moveRefusal} onSelect={onMove}>
        <span>{t("Move here")}</span>
        <small>{choice.moveRefusal ? refusalWords(choice.moveRefusal) : t("Its main place becomes this note.")}</small>
      </MenuItem>
      <MenuItem className="sb-drop-choice-item" disabled={!!choice.alsoRefusal} onSelect={() => onAlso(pins.pin)}>
        <span>{t("Also place here")}</span>
        <small>{choice.alsoRefusal ? refusalWords(choice.alsoRefusal) : t("It stays where it is and also shows here.")}</small>
      </MenuItem>
    </Menu>
  );
}
