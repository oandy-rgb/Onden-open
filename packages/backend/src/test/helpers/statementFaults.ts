// A database failure at the n-th writing statement of one piece of work (`underFault`), or at every statement that matches
// (`timingOutEvery`). It wraps the one place each engine
// runs a statement (pg's Client#query on a real Postgres, PglitePool#run on PGlite), as helpers/chaosSql.ts does, and counts
// only what runs inside that work's async context, so another request or background job never takes the fault.
//
// The statement is REPLACED by one the server itself fails on, so the transaction is left aborted exactly as a real failure
// leaves it (a later COMMIT rolls back; a catch that carries on finds nothing to carry on with):
//   disk_full   SQLSTATE 53100, what Postgres answers when it cannot extend a file
//   timeout     SQLSTATE 57014, a statement_timeout or a cancel
//   cut         the backend's own connection is ended (pg_terminate_backend; a real Postgres only)
//   lost_reply  the statement runs, then the caller hears a lost connection (a COMMIT that happened and whose answer never came)
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";

export type FaultKind = "disk_full" | "timeout" | "cut" | "lost_reply";
/** What the database says when the fault is one of the server's: a response body must never repeat it to the person. */
export const FAULT_MESSAGE = "could not extend file onden-injected";

type Plan = { at: number; kind: FaultKind; only?: RegExp; /** every statement that matches, reads too, and not only the `at`-th write */ every?: RegExp; seen: number; fired: string | null; closed: boolean };
const context = new AsyncLocalStorage<Plan>();

const WRITES = /^\s*(INSERT|UPDATE|DELETE|COMMIT)\b|^\s*WITH\b[\s\S]*?\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+(AS\s+\w+\s+)?SET)\b/i;

const raising = (code: string) => `DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '${code}', MESSAGE = '${FAULT_MESSAGE}'; END $$`;
const REPLACEMENT: Record<Exclude<FaultKind, "lost_reply">, string> = {
  disk_full: raising("53100"), timeout: raising("57014"), 
  // with something left to do after the signal, or the statement answers success before the backend notices it
  cut: "SELECT pg_terminate_backend(pg_backend_pid()), pg_sleep(5)",
};

/** The fault this statement takes, if any: it is one of the plan's `every`, or its n-th write. */
function taken(text: string): Plan | null {
  const plan = context.getStore();
  if (!plan || plan.closed) return null;
  if (plan.every) return plan.every.test(text) ? plan : null;
  if (plan.fired !== null || !WRITES.test(text) || (plan.only && !plan.only.test(text))) return null;
  if (++plan.seen !== plan.at) return null;
  plan.fired = text.replace(/\s+/g, " ").trim().slice(0, 100);
  return plan;
}

const lost = () => new Error("Connection terminated unexpectedly");

let installed = false;
export async function installStatementFaults(): Promise<void> {
  if (installed) return;
  installed = true;
  const pg = createRequire(import.meta.url)("pg") as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };
  const pgQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as string | { text?: string } | undefined;
    const plan = taken(typeof first === "string" ? first : first?.text ?? "");
    if (!plan) return pgQuery.apply(this, args);
    const callback = typeof args.at(-1) === "function" ? args.at(-1) as (e: unknown, r?: unknown) => void : null;
    if (plan.kind !== "lost_reply") return pgQuery.apply(this, callback ? [REPLACEMENT[plan.kind], callback] : [REPLACEMENT[plan.kind]]);
    if (callback) return pgQuery.apply(this, [...args.slice(0, -1), () => callback(lost())]);
    return (pgQuery.apply(this, args) as Promise<unknown>).then(() => { throw lost(); });
  };
  const { PglitePool } = await import("../../dbPglite.js");
  type Run = (text: string | { text: string }, params?: unknown[]) => Promise<unknown>;
  const proto = PglitePool.prototype as unknown as { run: Run };
  const run = proto.run;
  proto.run = function (this: unknown, text, params) {
    const plan = taken(typeof text === "string" ? text : text.text);
    if (!plan) return run.call(this, text, params);
    if (plan.kind !== "lost_reply") return run.call(this, REPLACEMENT[plan.kind]);
    return run.call(this, text, params).then(() => { throw lost(); });
  };
}

/** Run `work`; the plan's `at`-th writing statement inside it fails. `at: 0` only counts them. Statements it leaves running
 *  after it settles are not faulted. `only`: count just the writing statements that match it. */
export async function underFault<T>(at: number, kind: FaultKind, work: () => Promise<T>, only?: RegExp): Promise<{ value: T; writes: number; fired: string | null }> {
  const plan: Plan = { at, kind, only, seen: 0, fired: null, closed: false };
  try { return { value: await context.run(plan, work), writes: plan.seen, fired: plan.fired }; }
  finally { plan.closed = true; }
}

/** Run `work`; every statement inside it that matches, read or write, times out in the database each time it is run. */
export async function timingOutEvery<T>(statement: RegExp, work: () => Promise<T>): Promise<T> {
  const plan: Plan = { at: 0, kind: "timeout", every: statement, seen: 0, fired: null, closed: false };
  try { return await context.run(plan, work); }
  finally { plan.closed = true; }
}
