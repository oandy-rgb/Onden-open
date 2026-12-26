// Two things listed under one name cannot be chosen between: those say when each was added, to the second and with the
// year. A name nobody else has stays as it is.
import { t } from "./i18n";
import { dateLabel } from "./timeLabels";

export function nameToldApart<T extends { id: string; name: string }>(item: T, all: readonly T[], addedAt: string, shown = item.name): string {
  return all.some((other) => other.id !== item.id && other.name === item.name)
    ? t("{name} (added {date})", { name: shown, date: dateLabel(addedAt, "dateTime") })
    : shown;
}
