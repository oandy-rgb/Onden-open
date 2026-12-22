import { useContext, useEffect } from "react";
import { useHistoryEntry } from "../../hooks/useHistoryEntry";
import { PaneReading, PaneSide } from "../../hooks/usePageScrollRestore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { pushPageEntry, readEntryField, stepPaneEntry, writeEntryField } from "../../hooks/useUrlLocation";

/** What the reader shows over its list: an article, and when a link was followed from one, where from and (for a page
 *  of the feed's own site rather than another article) which address. `null` is the list. */
export type ReaderEntry = { id: string; from?: { id: string; title: string }; url?: string };
/** How an entry is shown: the side a next/prev article slides in from; a resume that fails quietly. */
export type ShowHow = { from?: "next" | "prev"; resume?: boolean };

/** What an entry of the history says about each pane's reader: the screen, and how many entries back the list is (one
 *  more for each entry pushed over the list's, kept by a rewrite). A pane not in it shows its list there. An entry with no
 *  record at all is not the reader's. */
type Stamp = { screen: ReaderEntry | null; listSteps: number };
type Stamps = Partial<Record<"A" | "B", Stamp>>;
const FIELD = "ondenReader";
const same = (a: ReaderEntry | null, b: ReaderEntry | null) => a?.id === b?.id && a?.from?.id === b?.from?.id && a?.url === b?.url;
/** How deep the screen is (list, article, a page followed from an article): only whether a change goes deeper. */
const level = (entry: ReaderEntry | null) => !entry ? 0 : entry.from ? 2 : 1;

/** The reader's way through history, one entry for each level of depth. The reader's own actions are `go`: going
 *  deeper (list to article, a followed link) pushes an entry that says what it shows, a change within a level (next
 *  article, back up a level) rewrites the entry shown, and then the screen is shown. A step of the browser only
 *  `show`s what the entry it arrives on says and writes nothing. `asked` is what was last asked to be shown, which
 *  may not be on the screen yet. Outside a pane the article and its link are window details (`useHistoryEntry`),
 *  with the same rule. */
export function useReaderHistory(shown: ReaderEntry | null, asked: () => ReaderEntry | null,
  show: (entry: ReaderEntry | null, how?: ShowHow) => void) {
  const pane = useContext(PaneReading);
  const side = useContext(PaneSide);
  const stamps = () => pane ? readEntryField<Stamps>(FIELD) : undefined;
  // The other pane's say stays on every entry this one writes.
  const write = (entry: ReaderEntry | null, push: boolean) => {
    const here = stamps()?.[side]?.listSteps ?? 0;
    const listSteps = !entry ? 0 : push ? here + 1 : here || 1;
    const next = { ...stamps(), [side]: { screen: entry, listSteps } satisfies Stamp };
    if (push) pushPageEntry({ [FIELD]: next }); else writeEntryField(FIELD, next);
  };

  const go = (entry: ReaderEntry | null, how: ShowHow = {}) => {
    if (pane) {
      const here = asked();
      if (level(entry) > level(here)) {
        // The entry left behind says what it showed, so a step back onto it is known to be the reader's.
        if (stamps()?.[side] === undefined) write(here, false);
        write(entry, true);
      } else write(entry, false);
    }
    show(entry, how);
  };
  const item = useHistoryEntry(!pane && !!shown, () => show(null), "ondenArticle");
  const link = useHistoryEntry(!pane && !!shown?.from, () => { const from = asked()?.from; if (from) show({ id: from.id }); }, "ondenRssLink");

  // A step onto an entry shows what the entry says. An entry with no record of the reader is not its step.
  // One that says what is asked already is the other pane's: a Back is still the pane in use going up one level
  // (link page, article, list), written into the entry so a reload shows the same; a Forward is not its own.
  const step = useStableCallback((direction: "back" | "forward") => {
    const record = stamps();
    if (!record) return false;
    const arrived = record[side]?.screen ?? null;
    const now = asked();
    if (!same(arrived, now)) { show(arrived); return true; }
    if (direction === "forward" || !now) return false;
    const up = now.from ? { id: now.from.id } : null;
    write(up, false);
    show(up);
    return true;
  });
  useEffect(() => {
    if (!pane) return;
    pane.stepDetail = step;
    return () => { delete pane.stepDetail; };
  }, [pane, step]);
  // A reload keeps the entries: the screen of the entry it lands on comes back.
  useEffect(() => {
    const screen = stamps()?.[side]?.screen;
    if (screen) show(screen);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the reader opens

  return {
    go,
    /** 「‹ 列表」: back over the levels when the entries are there, else the entry shown says the list. */
    list: () => {
      const back = stamps()?.[side]?.listSteps;
      if (back && stepPaneEntry("back", back)) return;
      item.leave();
      go(null);
    },
    /** 「‹ 回到…」: the article the link was followed from. */
    article: () => {
      const from = asked()?.from;
      if (!from || (pane && stepPaneEntry("back"))) return;
      link.leave();
      go({ id: from.id });
    },
  };
}
