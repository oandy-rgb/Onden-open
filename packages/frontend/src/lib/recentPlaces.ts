// The places picked lately in the place picker (components/PlacePicker): note or tag ids, newest first. Kept on
// this device for the signed-in account, like the command palette's last commands. Only the ids: a place that is
// gone, or not offered where the picker is open, is left out when the list is shown.
import { PREFS, getPrefJson, setPrefJson } from "./prefs";

const KEPT = 20; // more than are shown: some are not offered on a given screen

export function recentPlaces(): string[] {
  const stored = getPrefJson(PREFS.recentPlaces);
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
}

export function rememberPlace(id: string): void {
  setPrefJson(PREFS.recentPlaces, [id, ...recentPlaces().filter((other) => other !== id)].filter((_, i) => i < KEPT));
}
