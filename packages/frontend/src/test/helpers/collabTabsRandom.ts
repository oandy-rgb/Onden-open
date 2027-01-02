// Tabs of one person on a shared note, doing at random everything a tab can do: every typed line ends in the note once, or
// is kept for the person and told. One test file for pages that stay in their room over a cut (collabTabs.egWalker.test.ts) and one for pages
// that end their session (collabTabs.cutEnds.test.ts), because each simulated tab's modules stay in memory until the file ends.
//
//   COLLAB_TAB_SEED=<the seed a red test names> COLLAB_TAB_RUNS=40 npx vitest run src/test/collabTabs
import { describe, expect, it, vi, beforeEach } from "vitest";
import { collabWork } from "../../../../backend/src/modules/collab/room";
import { seedFrom } from "./propsConfig";
import { NoteServer, Page, UNKEPT_BEFORE_KILL_MS, checkLines, conflicted, eachTestStartsClean, keptVersions, pages, records, seeded, setTabs, settle, told, rooms } from "./collabPages";

/** Two or three tabs of one person, and sometimes another person, doing everything a tab can do to a shared note. */
/** `calm`: only typing, time, the network going and coming, and moving between notes: the server never stops, no tab goes, and lines
 *  are only added, so all of them go into the note by themselves. */
export async function runTabs(seed: number, index: number, calm = false) {
  localStorage.clear(); keptVersions.length = conflicted.length = told.length = 0; collabWork.clear();
  const next = seeded(seed * 100_003 + index);
  const pick = (n: number) => Math.floor(next() * n);
  const server = new NoteServer();
  const mine = 2 + pick(2);
  const open = [...Array.from({ length: mine }, (_, i) => new Page(`ann${i}`, server, "ann")), ...(mine === 2 && next() < 0.5 ? [new Page("bo", server)] : [])];
  setTabs(...open);
  for (const p of open) { await p.load(); await p.open(); }
  const typed: string[] = [];
  const typedBy = new Map<string, { page: Page; at: number }>();
  const mayVanish = new Set<string>();
  const log: string[] = [];
  const counts = { freezes: 0, takeovers: 0, closes: 0, kills: 0, restarts: 0, composed: 0 };
  let made = 0;
  // tabs with a word half typed in an IME (outside a room; in one the session holds the room's frames back itself)
  const composing = new Map<Page, (line: string) => void>();
  const newLine = (p: Page) => {
    const line = String.fromCodePoint(0x4e00 + typed.length).repeat(3); typed.push(line); typedBy.set(line, { page: p, at: Date.now() }); return line; };
  const choose = async (p: Page) => {
    composing.get(p)!(newLine(p)); composing.delete(p); counts.composed++; log.push(`${p.name} chooses the word`);
    await vi.advanceTimersByTimeAsync(0); // the composition's end is let through before another may begin
  };
  /** A killed tab (or a frozen one the system discards) loses what it had not yet written. */
  const lostWith = (page: Page, at: number) => { for (const [line, by] of typedBy) if (by.page === page && at - by.at < UNKEPT_BEFORE_KILL_MS) mayVanish.add(line); };
  const frozenAt = new Map<Page, number>();
  const steps = 30 + pick(30);
  for (let step = 0; step < steps; step++) {
    const p = open[pick(open.length)]!;
    let roll = pick(100);
    if (calm && ((roll >= 56 && roll < 60) || (roll >= 68 && roll < 83) || roll >= 89)) roll = 30; // (typing, in place of the rest)
    if (!calm && !composing.has(p) && !p.frozen && !p.inRoom && next() < 0.15) { composing.set(p, p.compose(1 + pick(50))); log.push(`${p.name} starts composing`); }
    // while composing, the editor takes no other typing and stays on the note
    if (composing.has(p) && !p.frozen && (roll < 30 || (roll >= 86 && roll < 89))) { if (roll < 20) await choose(p); else { await vi.advanceTimersByTimeAsync(600); log.push("time"); } }
    else if (p.frozen && roll < 70) { // nothing but time passes it by, until it wakes or goes
      if (roll < 40) { p.wake(); log.push(`${p.name} wakes`); }
      else { await vi.advanceTimersByTimeAsync([600, 2500, 9000][pick(3)]!); log.push("time"); }
    }
    else if (roll < 30 && !p.frozen) { const line = newLine(p); p.type(line, 1 + pick(50)); log.push(`${p.name} types ${line}`); }
    else if (composing.has(p) && !p.frozen && roll >= 89 && roll < 95) { await choose(p); }
    else if (roll < 48) { const ms = [10, 110, 600, 1600, 2500, 9000][pick(6)]!; await vi.advanceTimersByTimeAsync(ms); log.push(`time ${ms}`); }
    else if (roll < 56) { p.disconnect(); log.push(`${p.name} offline`); }
    else if (roll < 60) { p.cut = next() < 0.5 ? "before" : "after"; log.push(`${p.name} requests die ${p.cut}`); }
    else if (roll < 68) { await p.reconnect(); log.push(`${p.name} online`); }
    else if (roll < 75) { if (!p.frozen) { counts.freezes++; frozenAt.set(p, Date.now()); await p.freeze(); log.push(`${p.name} freezes`); } }
    else if (roll < 83) { if (!p.frozen) { if (records()) counts.takeovers++; await p.takeUpLeft(); log.push(`${p.name} takes up`); } }
    else if (roll < 86) { p.leave(); log.push(`${p.name} leaves`); }
    else if (roll < 89) { await p.open(); log.push(`${p.name} opens`); }
    else if (roll < 95) { // the tab goes, closed or killed, and a new one takes its place
      const killed = next() < 0.5 || p.frozen;
      if (killed) lostWith(p, p.frozen ? frozenAt.get(p)! : Date.now());
      counts[killed ? "kills" : "closes"]++;
      composing.delete(p); // a word never chosen goes with its tab
      await p.end(killed);
      // (what it had queued for an ordinary save is on the device: the next tab sends it)
      const after = new Page(`${p.user}${mine + ++made}`, server, p.user);
      after.online = p.online; after.queue.push(...p.queue.splice(0));
      open[open.indexOf(p)] = after; pages.push(after);
      await after.load(); await after.open(); log.push(`${p.name} is ${killed ? "killed" : "closed"}, ${after.name} opens`);
    }
    else if (roll < 98) { const stored = next() < 0.5; counts.restarts++; await server.restart(stored); log.push(`server restarts (${stored ? "stored" : "crash"})`); }
    else { await server.closeIdle(); p.sync(); log.push("idle close, sync"); }
  }
  for (const p of open) p.wake();
  for (const p of [...composing.keys()]) await choose(p);
  await settle(server, open);
  const label = `seed ${seed} run ${index}\n${log.join("\n")}\n`;
  const { inKept, inConflict, vanished } = checkLines(server, open, typed, label, mayVanish);
  expect(records(), `${label}: a record nobody dealt with`).toBe("");
  if (calm) expect(keptVersions, `${label}: kept for the person though nothing was in the way`).toEqual([]);
  for (const p of pages) await p.close();
  vi.clearAllTimers();
  return { ...counts, typed: typed.length, inKept, inConflict, vanished };
}

// From the run's fresh seed, one seed a test: COLLAB_TAB_SEED=<the seed a red test names> repeats it (first of the eight).
const FIRST_SEED = seedFrom("COLLAB_TAB_SEED");
const TAB_SEEDS = Array.from({ length: 8 }, (_, i) => FIRST_SEED + i);
const TAB_RUNS = Number(process.env.COLLAB_TAB_RUNS ?? 40);

/** The whole suite with a cut page that stays in its room, or ends its session (`rooms.stays`); called once by that way's test file. */
export function tabsAtRandom(stays: boolean) {
  const mode = stays ? "stays in the room" : "ends its session";
  eachTestStartsClean();
  beforeEach(() => { rooms.stays = stays; });

  describe(`a cut page that ${mode}: tabs of one person: typing, cuts, freezes, takeovers, closes, kills and restarts`, () => {
    for (const seed of TAB_SEEDS) {
      it(`seed ${seed}, ${TAB_RUNS} runs: every line stands once, or is kept and told`, async () => {
        const total = { freezes: 0, takeovers: 0, closes: 0, kills: 0, restarts: 0, composed: 0, typed: 0, inKept: 0, inConflict: 0, vanished: 0 };
        for (let index = 0; index < TAB_RUNS; index++) {
          const one = await runTabs(seed, index);
          for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += one[key];
        }
        console.log(`[collab-tabs] stays=${stays} seed=${seed} runs=${TAB_RUNS} ${JSON.stringify(total)}`);
      }, 600_000);
    }
  });
}
