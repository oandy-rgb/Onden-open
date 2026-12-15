// A child process that dies at a chosen statement of its own database work, for the kill tests of joining and exchanging (peerKillChaos.integration.test.ts).
// Loaded before the backend with `--import` and never by the product; it wraps the one place each engine runs a statement (dbPglite.ts PglitePool `run` on PGlite,
// pg's Client#query on a real Postgres), so no product file knows about it.
//
//   ONDEN_TEST_CHAOS='{"marks":[{"name":"page","match":"UPDATE sync_join SET page_hashes"}],"kill":{"match":"UPDATE sync_join SET state = .done.","nth":1,"when":"before","how":"sigkill"}}'
//
//   marks   after the COMMIT that follows a statement matching `match` (a regular expression), this process writes `[chaos] mark <name> <count>` to stderr: a test
//           waits for it to know a page (or a step) is in for good, without reading a database another process holds
//   kill    at the `nth` statement matching `match`: `when: "before"` dies before it runs (its transaction is open: what it started is rolled back at the next
//           start); `when: "afterCommit"` dies once the COMMIT that follows it has returned (it is in for good, and nothing after it ran). `how`:
//             "sigkill"  the process is killed (SIGKILL): no handler runs, the database is not closed
//             "engine"   the database engine stops answering (every statement from then on fails as a crashed wasm module does), and the process ends a moment
//                        later without closing it (PGlite only: a desktop whose engine aborted)
//           before dying it writes `[chaos] kill <match> <nth>` to stderr, so a test can tell the kill it asked for from a death of another cause.
//           `armed: false`: the kill counts nothing until the process is sent `{ type: "chaos-arm" }` (child_process IPC), so a statement the start runs
//           (the schedule's first look at its records) is not the one it dies at; the test sends it once the process answers.
import { createRequire } from "node:module";

type Rule = { match: string; nth?: number; when?: "before" | "afterCommit"; how?: "sigkill" | "engine"; armed?: boolean };
type Chaos = { marks?: { name: string; match: string }[]; kill?: Rule };

const raw = process.env.ONDEN_TEST_CHAOS;
const chaos: Chaos = raw ? JSON.parse(raw) as Chaos : {};
const marks = (chaos.marks ?? []).map((m) => ({ ...m, re: new RegExp(m.match), count: 0, armed: false }));
const kill = chaos.kill ? { ...chaos.kill, re: new RegExp(chaos.kill.match), seen: 0, armed: false, counting: chaos.kill.armed !== false } : null;
if (kill && !kill.counting) process.on("message", (m: unknown) => { if ((m as { type?: unknown } | null)?.type === "chaos-arm") kill.counting = true; });
let engineDead = false;

const say = (line: string) => process.stderr.write(`[chaos] ${line}\n`);
const die = (how: Rule["how"]) => {
  say(`kill ${kill!.match} ${kill!.nth ?? 1}`);
  if (how === "engine") {
    engineDead = true;
    setTimeout(() => process.exit(70), 1500);
    throw new Error("RuntimeError: unreachable (the database engine stopped)");
  }
  process.kill(process.pid, "SIGKILL");
};

/** Run `step` (one statement, `text`) under the rules. */
async function underRules<T>(text: string, step: () => Promise<T>): Promise<T> {
  if (engineDead) throw new Error("RuntimeError: unreachable (the database engine stopped)");
  const isCommit = /^\s*COMMIT\b/i.test(text);
  if (kill?.counting && !kill.armed && kill.re.test(text)) {
    kill.seen += 1;
    if (kill.seen === (kill.nth ?? 1)) {
      if ((kill.when ?? "before") === "before") die(kill.how);
      else kill.armed = true;
    }
  }
  for (const m of marks) if (m.re.test(text)) m.armed = true;
  const result = await step();
  if (isCommit) {
    for (const m of marks) if (m.armed) { m.armed = false; m.count += 1; say(`mark ${m.name} ${m.count}`); }
    if (kill?.armed) die(kill.how);
  }
  return result;
}

if (raw) {
  const require = createRequire(import.meta.url);
  const pg = require("pg") as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };
  const pgQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as string | { text?: string } | undefined;
    const text = typeof first === "string" ? first : first?.text ?? "";
    // pg's callback form is not used by the backend; a call with a callback passes through untouched
    if (typeof args.at(-1) === "function") return pgQuery.apply(this, args);
    return underRules(text, () => pgQuery.apply(this, args) as Promise<unknown>);
  };
  const { PglitePool } = await import("../../dbPglite.js");
  type Run = (text: string | { text: string }, params?: unknown[]) => Promise<unknown>;
  const proto = PglitePool.prototype as unknown as { run: Run };
  const run = proto.run;
  proto.run = function (this: unknown, text, params) {
    return underRules(typeof text === "string" ? text : text.text, () => run.call(this, text, params));
  };
}
export {};
