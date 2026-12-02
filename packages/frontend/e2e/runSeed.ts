// The run's seed for the randomized e2e specs (faults/randomSync), inside the runner container.
// scripts/lib/testSeed.mjs is the one source of seeds, but the container mounts only e2e/, so it cannot import it:
// run.sh picks the seed on the host and passes PROPS_SEED in. Every other way a spec is loaded (npm run check:specs,
// `playwright test --list`, a run without run.sh) has no PROPS_SEED; then this takes a fresh one the same way
// testSeed.mjs does, writes it to PROPS_SEED and prints the same line. playwright.config.ts calls it before any worker
// starts, so the workers inherit it and the whole run shares one seed.
import { randomInt } from "node:crypto";

const MAX_SEED = 2 ** 31 - 1;

/** PROPS_SEED when set (run.sh, or a replay), else a fresh seed written to PROPS_SEED and printed once. */
export function runSeed(): number {
  const raw = process.env.PROPS_SEED;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > MAX_SEED) throw new Error(`PROPS_SEED=${raw}: a seed is a whole number from 0 to ${MAX_SEED}`);
    return n;
  }
  const fresh = randomInt(1, MAX_SEED);
  process.env.PROPS_SEED = String(fresh);
  process.stderr.write(`[seed] PROPS_SEED=${fresh} (replay this run: PROPS_SEED=${fresh})\n`);
  return fresh;
}
