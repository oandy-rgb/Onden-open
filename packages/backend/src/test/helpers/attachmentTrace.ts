// The traces of the random attachment tests: a red run writes its steps to test-results/traces/ (CI uploads test-results/), and a test replays a trace without the
// generator, so changing what is drawn, or how often, does not lose a finding. ATTACHMENT_TRACE=<file> replays one file; a trace kept in src/test/traces/attachment/
// (attachment-*.json; its own folder, because stampedTraceReplay.integration.test.ts reads every .json directly in traces/) is replayed by every run. A step names things by the names the run gave them, never by an id the server made (helpers/attachmentWorld.ts).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KEPT = fileURLToPath(new URL("../traces/attachment/", import.meta.url));
const OUT = fileURLToPath(new URL("../../../../../test-results/traces/", import.meta.url));

export type Trace<S> = { test: string; steps: S[] };

/** Write the steps of a failed run as `name`.json (a later failure of the same seed, a smaller one while fast-check shrinks, replaces it); the answer is the line the
 *  failure's message carries. */
export function writeAttachmentTrace<S>(test: string, name: string, steps: readonly S[]): string {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `${name}.json`);
  writeFileSync(file, JSON.stringify({ test, steps }, null, 1));
  return `trace: ATTACHMENT_TRACE=${file} (replays these ${steps.length} steps without the generator)`;
}

/** The traces `test` replays: ATTACHMENT_TRACE's when it is this test's, and the kept ones. */
export function tracesOf<S>(test: string): Array<{ file: string } & Trace<S>> {
  const asked = process.env.ATTACHMENT_TRACE;
  const files = [
    ...(asked ? [resolve(asked)] : []),
    ...readdirSync(KEPT).filter((n) => n.startsWith("attachment-") && n.endsWith(".json")).map((n) => join(KEPT, n)),
  ];
  return files.map((file) => ({ file, ...(JSON.parse(readFileSync(file, "utf8")) as Trace<S>) })).filter((t) => t.test === test);
}
