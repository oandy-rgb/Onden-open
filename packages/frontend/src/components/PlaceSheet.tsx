import type { ComponentProps } from "react";
import { useT } from "../lib/i18n";
import { Button, Sheet } from "./ui";
import { PlacePicker } from "./PlacePicker";
import "./ConfirmDialog.css";
import "./MoveToDialog.css";

// PlacePicker as its own screen: a bottom sheet on a phone (ui/Sheet, steady: the list scrolls inside and the
// top edge stays put while the search narrows it), a centred card on a wide screen. For a caller that has no
// card of its own to draw the picker in (the create sheet and quick capture do).

export default function PlaceSheet({ title, onClose, ...picker }: { title: string } & ComponentProps<typeof PlacePicker>) {
  const t = useT();
  return (
    <Sheet label={title} className="move-to-layer" cardClassName="move-to-dialog" steady onClose={onClose}>
      <div className="move-to-heading">{title}</div>
      <PlacePicker {...picker} onClose={onClose} />
      <div className="move-to-actions">
        <Button onClick={onClose}>{t("Cancel")}</Button>
      </div>
    </Sheet>
  );
}
