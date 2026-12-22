// A keyed family of preferences: many small values written independently (`family.key` + ":" + id, same scope), so two
// tabs never read-modify-write one shared value and a write touches only its own entry. Apart from prefs.ts so that it is
// not in the boot JS.
import { prefKey, storage, type Pref } from "./prefs";

export function keyedPref(family: Pref, id: string): Pref {
  return { ...family, key: `${family.key}:${id}` } as Pref;
}

/** The ids of a keyed family's entries stored now (for this account when the family is an account key). */
export function keyedPrefIds(family: Pref): string[] {
  const store = storage();
  // An account key carries the account after the entry's own key (accountStorageKey): split a probe entry's stored key
  // around its id to get what every entry's stored key starts and ends with.
  const MARK = "\u0000";
  const probe = prefKey(keyedPref(family, MARK));
  if (!store || probe === null) return [];
  const [prefix, suffix] = probe.split(MARK) as [string, string];
  const ids: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && key.length > prefix.length + suffix.length && key.startsWith(prefix) && key.endsWith(suffix)) {
        ids.push(key.slice(prefix.length, key.length - suffix.length));
      }
    }
  } catch { return []; }
  return ids;
}
