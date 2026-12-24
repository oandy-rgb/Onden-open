import { useMemo } from "react";
import PlaceSheet from "../../components/PlaceSheet";
import { useAllNodes, useOnline } from "../../lib/appStore";
import { useCapabilities } from "../../lib/capabilities";
import { useT } from "../../lib/i18n";
import { noteChoiceGroups } from "../../lib/placeGroups";
import { useSpaces } from "../../lib/spaces";

// Pick the note a quote (or 「引用到筆記」's text) is appended to: the place
// picker (PlaceSheet) offering notes only, with no top level. Picking closes
// it; the caller appends.

type Props = {
  /** The sheet's title (「引用到…」 / 「加到現有筆記…」). */
  title: string;
  /** What will be added, in one line (the quote, or the article title). */
  subtitle: string;
  onPick: (noteId: string) => void;
  onClose: () => void;
};

export default function RssNotePickSheet({ title, subtitle, onPick, onClose }: Props) {
  const t = useT();
  const nodes = useAllNodes();
  const online = useOnline();
  const caps = useCapabilities(online);
  const { spaces } = useSpaces(online);
  const groups = useMemo(() => noteChoiceGroups(nodes, spaces, caps), [nodes, spaces, caps]);
  return (
    <PlaceSheet title={title} where={subtitle} groups={groups} current={null} currentMark="chosen" topLabel={null}
      searchLabel={t("Search notes…")} onPick={({ parentId }) => { if (parentId) onPick(parentId); }} onClose={onClose} />
  );
}
