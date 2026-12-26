// The note of one day, and what hangs under it (its captures), from the local copy; a slim bootstrap
// leaves bodies to the server, so the ones on show are fetched. The Journal page (DayPage) reads a day
// through this.

import { useMemo } from "react";
import { useShownBodies } from "../../../hooks/useShownBodies";
import { useAllNodes } from "../../../lib/appStore";
import { personalSpaceId } from "../../../lib/spaces";
import { dayChildren, dayNotesByDate } from "../journal";

export function useDayNote(date: string) {
  const nodes = useAllNodes();
  const spaceId = personalSpaceId();
  const byDate = useMemo(() => dayNotesByDate(nodes, spaceId), [nodes, spaceId]);
  const day = byDate.get(date);
  const captures = useMemo(() => (day ? dayChildren(nodes, day.id) : []), [nodes, day]);
  useShownBodies(day ? [day.id, ...captures.map((n) => n.id)] : []);
  return { nodes, day, captures, byDate };
}
