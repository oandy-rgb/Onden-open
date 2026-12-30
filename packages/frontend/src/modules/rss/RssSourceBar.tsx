import { Rss } from "lucide-react";
import { PhonePageHead } from "../../components/phone";
import { FilterChips, Pressable, type FilterChipOption } from "../../components/ui";
import { useT } from "../../lib/i18n";
import type { RssSource } from "./useRssUnread";
import type { RssCounts } from "./rssCounts";

// The row of small source tags at the top of the list: 全部 and each feed,
// scrolling sideways. It only picks what to look at; adding, fetching and
// editing feeds is the 「來源」 sheet (RssSourcesSheet), opened by the last
// button, or by a long press (contextmenu) on a tag. On a phone the same
// choices are the tabs of the page's top row (RssSourceHead) and the row below
// is not drawn (RssReaderPanel.css); 管理來源 is in that row's 「⋯」.

/** The 「個人」 view: the feeds of people, not publications. */
export const VOICES_VIEW = "voices";
/** 全部 as the row's value (the reader's own state says null). */
const ALL = "";

type Props = {
  sources: readonly RssSource[] | null;
  /** null = all, VOICES_VIEW, or a feed id. */
  active: string | null;
  counts: RssCounts;
  onPick: (sourceId: string | null) => void;
  onOpenSources: () => void;
};

/** 全部, 個人 and each feed, with what each still has unseen. */
function useFeedChoices({ sources, counts }: Pick<Props, "sources" | "counts">) {
  const t = useT();
  return [
    { value: ALL, title: t("All"), count: counts.total(sources), feed: false },
    ...((sources ?? []).some((s) => s.voice === "person") ? [{ value: VOICES_VIEW, title: t("People"), count: 0, feed: false }] : []),
    ...(sources ?? []).map((s) => ({
      value: s.id,
      title: `${s.last_error ? "⚠ " : ""}${s.title}`,
      count: counts.showFor(s.id) ? s.unseen : 0,
      feed: true,
    })),
  ];
}

export default function RssSourceBar({ sources, active, counts, onPick, onOpenSources }: Props) {
  const t = useT();
  const options: FilterChipOption<string>[] = useFeedChoices({ sources, counts }).map((c) => ({
    value: c.value,
    label: c.feed ? <span data-user-content>{c.title}</span> : c.title,
    count: c.count || undefined,
    onContextMenu: c.feed ? onOpenSources : undefined,
  }));
  return (
    <FilterChips className="rss-source-bar" label={t("Feeds")} value={active ?? ALL} options={options}
      onChange={(value) => onPick(value === ALL ? null : value)}
      trailing={(
        <Pressable className="rss-sources-open" onClick={onOpenSources} title={t("Manage feeds")} aria-label={t("Manage feeds")}>
          <Rss size={16} aria-hidden />
        </Pressable>
      )} />
  );
}

/** The phone's top row for this page (nothing on a computer). */
export function RssSourceHead({ sources, active, counts, onPick, onOpenSources }: Props) {
  const t = useT();
  const choices = useFeedChoices({ sources, counts });
  return (
    // No box of its own (the row stays sticky); it only hears a long press on a feed's tab.
    <div className="rss-source-head" onContextMenu={(e) => {
      if (!(e.target as Element).closest(".rss-feed-tab")) return;
      e.preventDefault();
      onOpenSources();
    }}>
      <PhonePageHead label={t("Feeds")}
        tabs={choices.map((c) => ({
          id: c.value || "all", label: c.title, current: (active ?? ALL) === c.value,
          mark: c.count ? <span className="rss-tab-count">{c.count}</span> : undefined,
          className: c.feed ? "rss-feed-tab" : undefined,
          onSelect: () => onPick(c.value === ALL ? null : c.value),
        }))}
        menu={[{ id: "feeds", label: t("Manage feeds"), onSelect: onOpenSources }]} />
    </div>
  );
}
