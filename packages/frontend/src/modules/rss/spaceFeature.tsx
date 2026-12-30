// Reading on a space's page: the feeds that are in the space, each opening the reader on that feed.
import { ChevronRight, Rss } from "lucide-react";
import EmptyState from "../../components/EmptyState";
import { Pressable } from "../../components/ui";
import { requestOpenFeature } from "../../lib/featureRequest";
import { useT } from "../../lib/i18n";
import type { SpaceFeature, SpacePageProps } from "../types";
import { useRssUnread } from "./useRssUnread";

function SpaceFeeds({ spaceId }: SpacePageProps) {
  const t = useT();
  const { sources } = useRssUnread();
  const here = sources?.filter((source) => source.space_id === spaceId);
  if (!here) return <EmptyState size="inline" title={t("Loading…")} />;
  if (here.length === 0) return <EmptyState size="inline" title={t("No subscriptions in this space.")} />;
  return (
    <ul className="space-page-list">
      {here.map((source) => (
        <li key={source.id} className="space-page-row">
          <Pressable type="button" className="space-page-open" onClick={() => requestOpenFeature("rss", { sourceId: source.id })}>
            <span className="space-page-name phone-list-text">{source.title}</span>
            {source.unseen > 0 && <span className="space-page-summary phone-small-label">{source.unseen}</span>}
            <ChevronRight size={20} aria-hidden="true" className="space-page-chevron" />
          </Pressable>
        </li>
      ))}
    </ul>
  );
}

/** How many feeds are in the space; null for none, or while they are unknown. */
function useSpaceFeeds(spaceId: string): string | null {
  const n = useRssUnread().sources?.filter((source) => source.space_id === spaceId).length;
  return n ? String(n) : null;
}

const feature: SpaceFeature = { order: 4, label: "Reading", Icon: Rss, useSummary: useSpaceFeeds, Page: SpaceFeeds };
export default feature;
