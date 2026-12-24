import { useMemo, useState } from "react";
import type { ContentNode } from "../lib/api";
import { useOnline } from "../lib/appStore";
import { useCapabilities } from "../lib/capabilities";
import { useT } from "../lib/i18n";
import { movePlaceGroups, pinPlaceGroups, type PlaceChoice } from "../lib/placeGroups";
import { spaceLabel, useSpaces, type Space } from "../lib/spaces";
import MoveToSpaceConfirm from "./MoveToSpaceConfirm";
import PlaceSheet from "./PlaceSheet";
import { displayTitle } from "../lib/noteLabel";
import { nodeIndexOf } from "../lib/nodeIndex";

// "Move to…" and "Also place under…" (a shortcut) from the note menu. Both are
// the place picker in its sheet (PlaceSheet).
//   • Move to…: one picker for the whole move — a space and a note in it, or
//     its top level. A pick in the note's own space is the ordinary change of
//     parent (`onPick`). A pick in another space is a move between spaces: it
//     is previewed first (who gains and loses sight of the note,
//     MovePreviewSummary), and only the 「移動」 button moves it (moveToSpace);
//     then the parent is set with the same `onPick`.
//   • Also place under…: a note only, in any space (a pin is a second place to
//     show the note, never a move, so it has no top level and no current place).

type Props = {
  node: ContentNode;
  nodes: readonly ContentNode[];
  /** "move" (default): `parentId` null is the top level. "pin": always a
   *  note — a pin is never at the top level. */
  purpose?: "move" | "pin";
  onPick: (parentId: string | null) => void;
  onClose: () => void;
};

export default function MoveToDialog({ node, nodes, purpose = "move", onPick, onClose }: Props) {
  if (purpose === "pin") return <PinPlace node={node} nodes={nodes} onPick={onPick} onClose={onClose} />;
  return <MovePlace node={node} nodes={nodes} onPick={onPick} onClose={onClose} />;
}

function PinPlace({ node, nodes, onPick, onClose }: Omit<Props, "purpose">) {
  const t = useT();
  const online = useOnline();
  const caps = useCapabilities(online);
  const { spaces } = useSpaces(online);
  const groups = useMemo(() => pinPlaceGroups(node, nodes, spaces, caps), [node, nodes, spaces, caps]);
  return (
    <PlaceSheet title={t("Also place “{title}” under…", { title: displayTitle(node.title) })} groups={groups} current={null} currentMark="chosen"
      topLabel={null} searchLabel={t("Search notes to also place it under…")} onClose={onClose}
      onPick={({ parentId }) => { onPick(parentId); onClose(); }} />
  );
}

/** A pick in another space, waiting for the person to confirm it. */
type Pending = { to: Space; parentId: string | null };

function MovePlace({ node, nodes, onPick, onClose }: Omit<Props, "purpose">) {
  const t = useT();
  const online = useOnline();
  const caps = useCapabilities(online);
  const { spaces } = useSpaces(online);
  const [pending, setPending] = useState<Pending | null>(null);
  const title = t("Move “{title}” to…", { title: displayTitle(node.title) });

  const origin = spaces.find((s) => s.id === node.space_id);
  const parentTitle = (id: string | null) => {
    const parent = id ? nodeIndexOf(nodes).get(id) : undefined;
    return id ? displayTitle(parent?.title) : null;
  };
  const here = [origin && spaceLabel(origin), parentTitle(node.parent_id ?? null) ?? t("Top level")].filter(Boolean).join(" › ");

  function pick(choice: PlaceChoice) {
    const to = choice.spaceId && choice.spaceId !== node.space_id ? spaces.find((s) => s.id === choice.spaceId) : undefined;
    if (to) { setPending({ to, parentId: choice.parentId }); return; }
    onPick(choice.parentId);
    onClose();
  }

  if (pending) {
    return (
      <MoveToSpaceConfirm node={node} to={pending.to} parentTitle={parentTitle(pending.parentId)} title={title} backLabel={t("Back")}
        onBack={() => setPending(null)} onClose={onClose}
        onMoved={() => {
          // The note now stands at its new space's top level; a note under another
          // note takes the ordinary change of parent from there.
          if (pending.parentId) onPick(pending.parentId);
          onClose();
        }} />
    );
  }

  return (
    <PlaceSheet title={title} groups={movePlaceGroups(node, nodes, spaces, caps, online)}
      current={{ spaceId: origin ? node.space_id ?? null : null, parentId: node.parent_id ?? null }} currentMark="here"
      searchLabel={t("Search places to move to…")} where={t("Now in: {where}", { where: here })}
      onPick={pick} onClose={onClose} />
  );
}
