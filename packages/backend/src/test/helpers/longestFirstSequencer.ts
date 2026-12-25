// The order test files start in when several run at once. A file that takes a quarter of an hour, started when the others are
// nearly done, adds that quarter hour to the run; so the files scripts/ci/pg-shard-durations.json records as long start first,
// longest first, and every other file follows in the run's random order (the same seed gives the same order).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const LONG_SECONDS = 120;
// Not utils.ts sha256Hex: vitest.config.ts loads this file without the package aliases that file needs.
const durations = JSON.parse(readFileSync(new URL("../../../../../scripts/ci/pg-shard-durations.json", import.meta.url), "utf8")) as Record<string, number>;

export class LongestFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, sequence } = this.ctx.config;
    const keyed = files.map((spec) => {
      const path = relative(root, spec.moduleId).split("\\").join("/");
      const seconds = durations[path] ?? 0;
      return { spec, long: seconds >= LONG_SECONDS ? seconds : 0, at: createHash("sha256").update(`${sequence.seed} ${path}`).digest("hex") };
    });
    return keyed.sort((a, b) => b.long - a.long || a.at.localeCompare(b.at)).map((k) => k.spec);
  }
}
