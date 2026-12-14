// What the transactions a piece of work opens cost: shared by the scale tests that print statements and time for a PR (stampedInboxScale, moveToSpaceScale).
import { performance } from "node:perf_hooks";
import { pool } from "../../db.js";

export type Tx = { statements: number; ms: number };
/** Every transaction `fn` opens (BEGIN … COMMIT/ROLLBACK on one client): how many statements it ran and how long it was open. */
export async function transactionsOf<T>(fn: () => Promise<T>): Promise<{ result: T; txs: Tx[] }> {
  const txs: Tx[] = [];
  const real = pool.connect.bind(pool) as (callback?: unknown) => Promise<{ query: (...a: unknown[]) => unknown; release: (e?: Error) => void }>;
  (pool as unknown as { connect: (callback?: unknown) => unknown }).connect = async (callback?: unknown) => {
    // pg-pool's callback form is pool.query's own connection (queryOnSeparateConnection: autocommit, outside the measured transactions); a wrapper
    // that dropped the callback left that query waiting for ever on a real server
    if (typeof callback === "function") return real(callback);
    const client = await real();
    const query = client.query, release = client.release;
    let at: { statements: number; start: number } | null = null;
    client.query = (...args: unknown[]) => {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
      if (/^BEGIN/.test(text)) at = { statements: 0, start: performance.now() };
      else if (at && (text === "COMMIT" || text === "ROLLBACK")) { txs.push({ statements: at.statements, ms: performance.now() - at.start }); at = null; }
      else if (at) at.statements++;
      return query.apply(client, args);
    };
    client.release = (e?: Error) => { client.query = query; client.release = release; release.call(client, e); };
    return client;
  };
  try { return { result: await fn(), txs }; } finally { (pool as unknown as { connect: unknown }).connect = real; }
}

