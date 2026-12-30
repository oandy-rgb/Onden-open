// The diaries of one space, by date: the person's own are their day notes (journal.dayNotesByDate), a shared space's
// are the ones with its derived ids (lib/dayNode spaceDiaryDate).
import { useMemo } from "react";
import type { ContentNode } from "../../lib/api";
import { useAllNodes } from "../../lib/appStore";
import { spaceDiaryDate } from "../../lib/dayNode";
import { isShownNote } from "../../lib/nodeTags";
import { dayIdLabel } from "../../lib/timeLabels";
import { usePersonalSpaceId } from "../../lib/spaces";
import { dayNotesByDate } from "./journal";

export function spaceDiaries(nodes: readonly ContentNode[], spaceId: string, personal: string | null): Array<[string, ContentNode]> {
  let byDate: Map<string, ContentNode>;
  if (spaceId === personal) byDate = dayNotesByDate(nodes.filter(isShownNote), spaceId);
  else {
    byDate = new Map();
    for (const node of nodes) {
      if (node.space_id !== spaceId || !isShownNote(node)) continue;
      const date = spaceDiaryDate(node);
      if (date && !byDate.has(date)) byDate.set(date, node);
    }
  }
  return [...byDate].sort(([a], [b]) => b.localeCompare(a));
}

export function useSpaceDiaries(spaceId: string): Array<[string, ContentNode]> {
  const nodes = useAllNodes();
  const personal = usePersonalSpaceId();
  return useMemo(() => spaceDiaries(nodes, spaceId, personal), [nodes, spaceId, personal]);
}

/** The newest diary's date, for the space page's row. */
export function useLatestDiary(spaceId: string): string | null {
  const date = useSpaceDiaries(spaceId)[0]?.[0];
  return date ? dayIdLabel(date) : null;
}
