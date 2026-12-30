// The inbox on a space's page: how many captures wait there, and the inbox narrowed to that space.
import { Inbox } from "lucide-react";
import { useAllNodes, useTagRows } from "../../lib/appStore";
import type { SpaceFeature, SpacePageProps } from "../types";
import { pendingCaptures } from "./inbox";
import { Inboxed } from "./InboxScreen";

/** How many captures of the space wait to be filed; null for none. */
function useSpaceWaiting(spaceId: string): string | null {
  const nodes = useAllNodes();
  const tags = useTagRows();
  const n = pendingCaptures(nodes, tags).filter((node) => node.space_id === spaceId).length;
  return n ? String(n) : null;
}

function SpaceInbox({ spaceId, onOpenNode }: SpacePageProps) {
  return <Inboxed spaceId={spaceId} onOpenNode={onOpenNode} />;
}

const feature: SpaceFeature = { order: 3, label: "Inbox", Icon: Inbox, useSummary: useSpaceWaiting, Page: SpaceInbox };
export default feature;
