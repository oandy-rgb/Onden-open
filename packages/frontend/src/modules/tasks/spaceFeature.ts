// Tasks on a space's page: how many are open there, and the Tasks page narrowed to that space.
import { useMemo } from "react";
import { ListChecks } from "lucide-react";
import { useAllNodes, useTaskRows } from "../../lib/appStore";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { isOpen, showOnlySpace } from "../../lib/tasks";
import type { SpaceFeature } from "../types";

/** How many open tasks are in the space: its notes' and its own; null for none. */
function useSpaceOpenTasks(spaceId: string): string | null {
  const nodes = useAllNodes();
  const tasks = useTaskRows();
  return useMemo(() => {
    const notes = nodeIndexOf(nodes);
    const n = tasks.filter((task) => isOpen(task.status)
      && (task.node_id ? notes.get(task.node_id)?.space_id : task.space_id) === spaceId).length;
    return n ? String(n) : null;
  }, [nodes, tasks, spaceId]);
}

const feature: SpaceFeature = {
  order: 1, label: "Tasks", Icon: ListChecks, inShared: true, useSummary: useSpaceOpenTasks,
  open: (spaceId, { spaceIds, openView }) => { showOnlySpace(spaceIds, spaceId); openView("tasks"); },
};
export default feature;
