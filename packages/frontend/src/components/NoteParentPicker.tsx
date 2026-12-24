import { useMemo } from "react";
import type { ContentNode } from "../lib/api";
import { useOnline } from "../lib/appStore";
import { useCapabilities } from "../lib/capabilities";
import { useT } from "../lib/i18n";
import { parentPlaceGroups } from "../lib/placeGroups";
import { PlacePicker } from "./PlacePicker";
import PlaceSheet from "./PlaceSheet";

// The note's own place, changed from its path line (NoteBreadcrumb on a wide screen, PhoneNoteLocation on a
// phone): the place picker over the note's own space. Moving to another space is 「移動到…」(MoveToDialog).

type Props = {
  node: ContentNode;
  /** The notes a parent can be picked from (the notes tree). */
  nodes: readonly ContentNode[];
  /** Its own bottom sheet (phone) rather than inside the caller's popover. */
  asSheet?: boolean;
  /** null = the top level. Not called for the note's current place. */
  onPick: (parentId: string | null) => void;
  onClose: () => void;
};

export default function NoteParentPicker({ node, nodes, asSheet, onPick, onClose }: Props) {
  const t = useT();
  const caps = useCapabilities(useOnline());
  const groups = useMemo(() => parentPlaceGroups(node, nodes, caps), [node, nodes, caps]);
  const Picker = asSheet ? PlaceSheet : PlacePicker;
  return (
    <Picker title={t("Move…")} groups={groups} current={{ spaceId: null, parentId: node.parent_id ?? null }} currentMark="here"
      searchLabel={t("Search parent notes…")} onClose={onClose}
      onPick={({ parentId }) => { onPick(parentId); onClose(); }} />
  );
}
