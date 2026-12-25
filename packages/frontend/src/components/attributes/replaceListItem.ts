/** `list` with the entry a person was editing replaced by what they typed. The entry is found by the text it had when
 *  the typing began (`was`; the one nearest `at`, where it was then), since another device may have added or removed
 *  entries above it. Gone from the list: the typed text is added at the end. No other entry is dropped or overwritten. */
export function replaceListItem(list: readonly string[], at: number, was: string, typed: string): string[] {
  let found = -1;
  list.forEach((item, i) => { if (item === was && (found < 0 || Math.abs(i - at) < Math.abs(found - at))) found = i; });
  if (found >= 0) return list.map((item, i) => i === found ? typed : item);
  return typed === "" ? [...list] : [...list, typed];
}
