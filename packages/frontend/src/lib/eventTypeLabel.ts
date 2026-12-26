// An event code's readable name (lib/eventKinds hands this on, so callers import from there).

import { t } from "./i18n";

/** Readable, translated name for an event code ("編輯筆記"). A code with no
 *  wording yet reads as plain words ("node purged"), never as the code. The
 *  codes are the dictionary keys, so English reads the same way. */
export function eventTypeLabel(type: string): string {
  const label = t(type);
  return label === type ? type.toLowerCase().replace(/_/g, " ") : label;
}
