// Prints, one per line, the given test files that the package's vitest config would collect (its include minus its exclude).
//   cd packages/<pkg> && node ../../scripts/lib/vitestCollects.mjs [--config <file>] <relative test file>...
// scripts/repeat-changed-tests.sh asks this before running a changed file alone: a file the config excludes (a fuzz or
// Lean test, run by its own config) makes `vitest run <file>` exit 1 with "No test files found". Reading the config through
// vitest itself keeps one list of exclusions: the config's.
import { resolve } from "node:path";
import { createVitest } from "vitest/node";

const args = process.argv.slice(2);
let config;
if (args[0] === "--config") { config = args[1]; args.splice(0, 2); }
const vitest = await createVitest("test", { watch: false, run: true, config, reporters: [] });
try {
  const specs = await vitest.globTestSpecifications(args);
  const collected = new Set(specs.map((s) => s.moduleId));
  for (const f of args) if (collected.has(resolve(f))) console.log(f);
} finally {
  await vitest.close();
}
