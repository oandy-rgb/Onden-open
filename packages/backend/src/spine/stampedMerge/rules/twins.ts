// Two task lines two devices made for one paragraph (sync-stage1-remaining A43): which of them are read as one task. A cross-row rule over replicated
// candidates, pure; services/tasksStore.ts gathers the candidates and keeps each node's answer (refreshTwinPairs).

export type TwinPair = { twinTask: string; keptTask: string };

/**
 * The ONE rule that picks the pairs, from every candidate a node finds (pure; a function of the SET of candidates, never of the order they were found in):
 *   - a candidate whose twin and kept task are not two task lines of one note (`valid` false: the caller checks it against the paragraph rows) is no pair;
 *   - a twin named with two different kept tasks is no pair (which one would be a guess);
 *   - a task that is a twin in one candidate and kept in another (a→b with b→a, or a→b→c) is in no pair: a task is never read through a task that is
 *     itself read as another.
 * No product write makes the last two (a save names the row the text shows; every node holding the same heads names the same one), so they are left alone, never
 * refused: what holds them is not one bundle's doing, and refusing would stop every bundle after it. Sorted by twin task.
 */
export function pairsOf(candidates: readonly { twin: string; kept: string; valid: boolean }[]): TwinPair[] {
  const keptOf = new Map<string, Set<string>>();
  for (const c of candidates) if (c.valid && c.twin !== c.kept) (keptOf.get(c.twin) ?? keptOf.set(c.twin, new Set()).get(c.twin)!).add(c.kept);
  const single = [...keptOf].filter(([, k]) => k.size === 1).map(([twin, k]) => ({ twinTask: twin, keptTask: [...k][0]! }));
  const twins = new Set(keptOf.keys()), kept = new Set(single.map((p) => p.keptTask));
  return single.filter((p) => !twins.has(p.keptTask) && !kept.has(p.twinTask)).sort((a, b) => (a.twinTask < b.twinTask ? -1 : a.twinTask > b.twinTask ? 1 : 0));
}
