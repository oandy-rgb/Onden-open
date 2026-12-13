// Runs saveCost.measure.ts with the backend's own test setup (aliases, database helpers). Not part of any CI run: a measurement, it asserts only that the edits verify.
//   cd packages/backend && DATABASE_URL=postgres://…/onden_step1_test npx vitest run --config ../../docs/research/eg-walker-bench/bench/src/step1/vitest.step1.config.ts
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import backend from "../../../../../../packages/backend/vitest.config.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const config = mergeConfig(backend, defineConfig({
  root: fileURLToPath(new URL("../../../../../../packages/backend", import.meta.url)),
  test: { dir: here, reporters: ["default"], maxWorkers: 1 },
}));
// only this folder's measurement (mergeConfig would add to the backend's src/**/*.test.ts)
config.test!.include = ["**/*.measure.ts"];
export default config;
