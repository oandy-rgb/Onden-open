import { t } from "../lib/i18n";
import type { NoteSearchOutcome } from "../lib/data";

const INCOMPLETE = "Some note text is not on this device yet, so this list may be incomplete";

/** One quiet line above search results that came from this device's copy
 *  (the sidebar and the command palette share it). Nothing when online. */
export function SearchOfflineNotice({ outcome, className }: { outcome: Pick<NoteSearchOutcome, "offline" | "fieldFilterSkipped" | "bodiesMayBeMissing"> | null; className?: string }) {
  if (!outcome?.offline) return null;
  return (
    <p className={className ?? "search-offline-notice"} role="status">
      {t("Offline results")}
      {outcome.fieldFilterSkipped && ` · ${t("Fields can't be filtered offline")}`}
      {outcome.bodiesMayBeMissing && ` · ${t(INCOMPLETE)}`}
    </p>
  );
}

/** The same quiet line beside a picker's list (`@`, `((`): the picker shows it when the search's own outcome says `bodiesMayBeMissing`. */
export function SearchIncompleteNotice({ className }: { className?: string }) {
  return <p className={className ?? "search-offline-notice"} role="status">{t(INCOMPLETE)}</p>;
}
