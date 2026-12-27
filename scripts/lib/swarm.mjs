// Swarm testing for the random simulators: each run switches on only some kinds of operation, so kinds that usually
// drown each other out get runs of their own, and a tally says what the runs actually reached. A state that no run
// reached makes the test red: a green run that never got there proves nothing about it.
//
// The one owner of both halves; the simulators only say which kinds they have and what they count.
// Which kinds are on comes from the run's own random draws, so the run's seed replays it.

/** A run in four keeps every kind on: the full mix still gets its runs. */
const FULL_SHARE = 0.25;

/**
 * The kinds one run switches on, in the order given. `draws`: kinds.length + 1 uniform numbers in [0, 1) from the run's
 * seed (the first says whether the run keeps everything, then one a kind). `always`: kinds no run leaves out.
 * `needs`: a kind that is on brings the kinds it does nothing without (`{ undelete: ["delete"] }`). A name of
 * `always` or `needs` that is not in `kinds` (one left out by hand for this run) is passed over.
 */
export function swarmOn(kinds, draws, { always = [], needs = {} } = {}) {
  if (draws.length !== kinds.length + 1) throw new Error(`swarmOn: ${kinds.length + 1} draws wanted, got ${draws.length}`);
  if (draws[0] < FULL_SHARE) return [...kinds];
  const on = new Set([...always, ...kinds.filter((_, i) => draws[i + 1] < 0.5)]);
  // A Set visits what is added while it is being walked, so chains of needs close.
  for (const kind of on) for (const need of needs[kind] ?? []) on.add(need);
  return kinds.filter((kind) => on.has(kind));
}

/** `swarmOn` as a fast-check arbitrary (`fc` is the caller's): chain the run's generator on it. It does not shrink, so
 *  shrinking a failure keeps the kinds that were on. */
export function swarmArbitrary(fc, kinds, options) {
  const unit = fc.noBias(fc.integer({ min: 0, max: 999 })).map((n) => n / 1000);
  return fc.noShrink(fc.tuple(...Array.from({ length: kinds.length + 1 }, () => unit))).map((draws) => swarmOn(kinds, draws, options));
}

/** Counts of what a test's runs reached. */
export function createTally(title) {
  const counts = new Map();
  return {
    hit(name, n = 1) { counts.set(name, (counts.get(name) ?? 0) + n); },
    count: (name) => counts.get(name) ?? 0,
    /** One line a name, `required` first and in its order, so a name at 0 is printed too. */
    table(required = []) {
      const names = [...required, ...[...counts.keys()].filter((name) => !required.includes(name)).sort()];
      return `[swarm] ${title}\n${names.map((name) => `  ${String(counts.get(name) ?? 0).padStart(7)}  ${name}`).join("\n")}`;
    },
    /** Prints the table, then fails on the names of `required` no run reached. `replay`: how to run these very runs again. */
    assertTouched(required, replay) {
      console.log(this.table(required));
      const missing = required.filter((name) => !counts.get(name));
      if (missing.length) throw new Error(`${title}: no run reached ${missing.join(", ")}\n  replay: ${replay}`);
    },
  };
}
