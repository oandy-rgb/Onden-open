// Two focus sessions of one person that ran at once (4.4, decision A): both stay; the earlier one is taken to have ended when the next one began,
// so time is not counted twice. A view, like names.ts: the data keeps `end = null`.
// "The next one" is the person's next session by start, running or ended: once the later one is ended, the earlier one stays ended where the later
// began (a rule over running sessions only would show it running again). So at most one session of a person runs in the view: the last one, if it is open.
export type FocusSession = { id: string; actor: string; startedAt: number; endedAt: number | null };
export type FocusFix = { id: string; endedAt: number };

// Records begun at one instant: the open one is the later, so a record started in the very millisecond the last one ended is the running one
// (the ids are random and say nothing about order). Two open ones at one instant go by id.
const byStart = (a: FocusSession, b: FocusSession) =>
  a.startedAt - b.startedAt || Number(a.endedAt === null) - Number(b.endedAt === null) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The open sessions whose end has to be shown as the start of the person's next session. Several open at once chain: each ends when the next starts. */
export function resolveRunningFocus(sessions: readonly FocusSession[]): FocusFix[] {
  const fixes: FocusFix[] = [];
  const byActor = new Map<string, FocusSession[]>();
  for (const s of sessions) byActor.set(s.actor, [...(byActor.get(s.actor) ?? []), s]);
  for (const [, mine] of byActor) {
    mine.sort(byStart);
    mine.forEach((s, i) => { if (s.endedAt === null && i + 1 < mine.length) fixes.push({ id: s.id, endedAt: mine[i + 1]!.startedAt }); });
  }
  return fixes.sort((a, b) => (a.id < b.id ? -1 : 1));
}
