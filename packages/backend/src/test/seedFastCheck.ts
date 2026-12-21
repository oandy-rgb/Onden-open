// Setup file (vitest.config.ts setupFiles): an `fc.assert` that names no seed takes the run's seed, so PROPS_SEED replays it too.
import fc from "fast-check";
import { seedFastCheck } from "../../../../scripts/lib/testSeed.mjs";

seedFastCheck(fc);
