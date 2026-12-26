// The steps a random test really ran, as data (issue #2757): a red run writes them to a file, and helpers/replayTrace.ts runs them again without the
// generator, so a finding stays pinned when the generator changes (a seed only pins it while the generator draws the same writes: #2697 lost one that way).
//
// What is recorded is what goes through the funnels of helpers/stampedBundleWorld.ts: a route call (Peer.call), a row write (writeAsOwner), a permanent
// delete (purgeAsOwner), and reading and taking a change bundle, in the order they ran, with how far the clock ran ahead. A write a test makes around them
// (a bare q()) is not in the file, and the replay would not make it.
//
// Ids differ between two databases. An id the test chose is kept as it is. An id the database already held when a step first named it is kept with the
// name of its row (NAMED), which the run gave it and a new database gives too; one a POST returned is paired with the id the replay's POST returns.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFailed } from "vitest";
import { q } from "../../db.js";

/** Where a red run leaves its trace: under test-results/, which CI uploads from every test job. */
export const TRACE_DIR = resolve(fileURLToPath(import.meta.url), "../../../../../../test-results/traces");

export type Named = Record<string, { table: string; name: string }>;
export type Step = (
  | { k: "call"; peer: string; method: string; path: string; body?: unknown; refused?: number; stopped?: true; made?: string }
  | { k: "sql"; peer: string; sql: string; params: unknown[] }
  | { k: "purge"; peer: string; ids: string[] }
  | { k: "bundle"; from: string; to: string; n: number; pageBytes?: number }
  | { k: "take"; to: string; n: number }
  | { k: "resend"; from: string; to: string }
) & { names?: Named; aheadMs?: number };

export type Trace = {
  version: 1;
  /** Which property to judge the replayed nodes by (helpers/traceChecks.ts). */
  check: string;
  /** The seed that drew the run, for the reader only: the replay does not use it. */
  seed: number;
  peers: string[];
  /** The ids the world was built with, by role: the replay pairs each with the same role of its own world. */
  roles: Record<string, string>;
  steps: Step[];
  failure?: string;
};

/** How each table names a row, in the words the run gave it. */
export const NAMED: ReadonlyArray<{ table: string; name: string }> = [
  { table: "content_nodes", name: "node_type || ' ' || title" },
  { table: "spaces", name: "name" },
  { table: "actors", name: "type || ' ' || name" },
  { table: "note_pointers", name: "COALESCE(display_prefix, '')" },
  { table: "rss_subscriptions", name: "title" },
  { table: "rss_mutes", name: "keyword" },
  { table: "external_calendars", name: "name" },
  { table: "function_refs", name: "function_id || '/' || instance || '/' || COALESCE((SELECT title FROM content_nodes h WHERE h.id = holder_node_id), CASE WHEN holder_space_id IS NOT NULL THEN 'space' ELSE 'block' END)" },
  { table: "ai_edit_suggestion_items", name: "(SELECT proposal_hash FROM ai_edit_suggestions s WHERE s.id = suggestion_id) || '/' || seq" },
  { table: "ai_edit_suggestions", name: "proposal_hash" },
  { table: "focus_sessions", name: "COALESCE(note, '')" },
];

export const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The name of the row `id` is, on the database this process is on; null when no table of NAMED holds it, or its name is not the only one of its table. */
async function nameOf(id: string): Promise<{ table: string; name: string } | null> {
  for (const { table, name } of NAMED) {
    const found = (await q<{ n: string }>(`SELECT (${name})::text AS n FROM ${table} WHERE id::text = $1`, [id])).rows[0];
    if (!found) continue;
    const same = (await q<{ c: string }>(`SELECT count(*)::text AS c FROM ${table} WHERE (${name})::text = $1`, [found.n])).rows[0]!.c;
    return same === "1" ? { table, name: found.n } : null;
  }
  return null;
}

export class Recorder {
  readonly trace: Trace;
  private readonly known: Set<string>;
  private bundles = 0;
  private readonly refusals = new WeakMap<object, Step & { k: "call" }>();
  private readonly numberOf = new WeakMap<object, number>();

  constructor(init: Pick<Trace, "check" | "seed" | "peers" | "roles">) {
    this.trace = { version: 1, ...init, steps: [] };
    this.known = new Set(Object.values(init.roles));
  }

  /** Records `step` before it runs (a step that throws is part of the trace), naming the ids it uses for the first time. */
  async add(step: Step): Promise<Step> {
    const names: Named = {};
    for (const id of JSON.stringify(step).match(UUIDS) ?? []) {
      if (this.known.has(id)) continue;
      this.known.add(id);
      const name = await nameOf(id);
      if (name) names[id] = name;
    }
    // a copy: the caller may go on to change the objects it passed
    const kept = JSON.parse(JSON.stringify(Object.keys(names).length ? { ...step, names } : step)) as Step;
    this.trace.steps.push(kept);
    return kept;
  }

  /** The number a bundle read now is taken by later. */
  bundle(bundle: object, n: number): void { this.numberOf.set(bundle, n); }
  nextBundle(): number { return this.bundles++; }
  numberOfBundle(bundle: object): number {
    const n = this.numberOf.get(bundle);
    if (n === undefined) throw new Error("operationTrace: a bundle that bundleFor did not read cannot be recorded (a test made or changed it by hand)");
    return n;
  }

  /** `step` was refused with `error`. The generator takes many refusals as part of a run; which one it did not is known only when `draw` ends. */
  refused(step: Step & { k: "call" }, status: number, error: object): void { step.refused = status; this.refusals.set(error, step); }
  /** `draw` ended with `error`: when a refusal is what ended it, that step's refusal is the finding, and a replay must not take it as expected. */
  stoppedBy(error: unknown): void {
    for (let e = error; e instanceof Error; e = e.cause) {
      const step = this.refusals.get(e);
      if (step) { step.stopped = true; return; }
    }
  }

  /** `id` is one the step made: the replay pairs it with the one its own step returns. */
  made(step: Step & { k: "call" }, id: string): void { step.made = id; this.known.add(id); }
}

let active: Recorder | null = null;
/** The recorder of the test that is running, while it draws its writes; null otherwise. */
export const recording = (): Recorder | null => active;

/** Writes `trace` under TRACE_DIR and returns the path. */
export function writeTrace(trace: Trace, dir = TRACE_DIR): string {
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${trace.check}-${trace.seed}-${process.pid}-${Date.now()}.json`);
  writeFileSync(path, `${JSON.stringify(trace, null, 1)}\n`);
  return path;
}

/**
 * Runs `draw` (the writes and exchanges a random test draws) with recording on. If the test fails, in `draw`, in the checks after it or in the ending a
 * setup file runs after the test, the steps `draw` ran are written to a file and its path printed. Returns the trace (a test of the replay reads it).
 */
export async function traced(init: ConstructorParameters<typeof Recorder>[0], draw: () => Promise<void>): Promise<Trace> {
  if (active) throw new Error("operationTrace: a recording is running already");
  const recorder = new Recorder(init);
  onTestFailed(({ task }) => {
    recorder.trace.failure = String(task.result?.errors?.[0]?.message ?? "").slice(0, 4_000);
    const path = writeTrace(recorder.trace);
    console.error(`[trace] ${recorder.trace.steps.length} steps of seed ${recorder.trace.seed} written to ${path}\n[trace] replay without the generator: ONDEN_TRACE=${path} npx vitest run src/test/stampedTraceReplay.integration.test.ts`);
  });
  active = recorder;
  try { await draw(); } catch (error) { recorder.stoppedBy(error); throw error; } finally { active = null; }
  return recorder.trace;
}
