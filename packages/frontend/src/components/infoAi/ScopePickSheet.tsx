import { useMemo } from "react";
import { useOnline, useSearchableNodes, useTagRows } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { displayTitle } from "../../lib/noteLabel";
import { SCOPE_MAX, type ScopeChip } from "../../lib/noteChat";
import { listsAsNote } from "../../lib/nodeTags";
import { readChoiceGroups, tagPlaceGroup, type PlaceGroup } from "../../lib/placeGroups";
import { useSpaces } from "../../lib/spaces";
import PlaceSheet from "../PlaceSheet";

// What the AI is to read, chosen on a phone: the place picker as a bottom sheet (search, used lately, each
// space's tree). It lists the notes this person sees, except the open one, which is always read.

/** `any`: what `@` offers, notes and tags. */
export type ScopePickKind = ScopeChip["kind"] | "any";

export default function ScopePickSheet({ kind, nodeId, chips, onPick, onClose }: {
  kind: ScopePickKind;
  /** The open note: not listed. */
  nodeId: string;
  chips: readonly ScopeChip[];
  onPick: (chip: ScopeChip) => void;
  onClose: () => void;
}) {
  const t = useT();
  const nodes = useSearchableNodes();
  const tags = useTagRows();
  const { spaces } = useSpaces(useOnline());
  const groups = useMemo(() => {
    const out: PlaceGroup[] = kind === "tag" ? [] : readChoiceGroups(nodes.filter((n) => listsAsNote(n) && n.id !== nodeId), spaces);
    if (kind !== "note") {
      const [all] = tagPlaceGroup(tags ?? [], () => true);
      out.push(kind === "any" ? { ...all!, label: t("Tags") } : all!);
    }
    return out;
  }, [kind, nodes, tags, spaces, nodeId, t]);
  const checked = useMemo(() => new Set(chips.map((chip) => chip.id)), [chips]);
  const words = {
    note: { title: t("Notes for the AI to read"), search: t("Search notes…") },
    tag: { title: t("Tags for the AI to read"), search: t("Search tags…") },
    any: { title: t("Notes and tags for the AI to read"), search: t("Search notes and tags…") },
  }[kind];

  const pick = (id: string) => {
    if (chips.length >= SCOPE_MAX) return;
    const note = nodeIndexOf(nodes).get(id);
    const tag = note ? undefined : tags?.find((row) => row.id === id);
    if (note) onPick({ kind: "note", id, title: displayTitle(note.title) });
    else if (tag) onPick({ kind: "tag", id, title: tag.name });
  };

  return <PlaceSheet title={words.title} searchLabel={words.search} groups={groups} current={null} currentMark="chosen"
    topLabel={null} checked={checked} listLabel={t("Notes and tags to add")} emptyText={t("Nothing matches")}
    onPick={({ parentId }) => { if (parentId) pick(parentId); }} onClose={onClose} />;
}
