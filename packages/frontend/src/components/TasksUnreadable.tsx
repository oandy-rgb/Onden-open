import { useT } from "../lib/i18n";
import { dataSync } from "../lib/data";
import EmptyState from "./EmptyState";

/** What a task list shows when this device's saved tasks could not be read (ReadStatus "unreadable"): not "Loading…" for
 *  ever and not an empty list that says there is nothing. */
export default function TasksUnreadable() {
  const t = useT();
  return (
    <div role="alert">
      <EmptyState size="panel" title={t("Couldn't read the tasks kept on this device")} description={t("Your notes are safe. Try reading them again.")}
        ctaLabel={t("Try again")} onCta={() => dataSync.retryCachedRelations()} />
    </div>
  );
}
