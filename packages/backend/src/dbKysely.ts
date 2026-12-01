// The typed query builder: `db` is Kysely<DB> whose driver hands every statement to db.ts q().
// So `db` joins the open withTransaction()/mutate() transaction exactly as q() does (and uses the pool
// outside one), runs on real Postgres and PGlite alike, and every check that wraps q() has one place.
// Row types come from dbSchema.generated.ts; after a migration run `npm run db:types`.
// How to write a query: docs/architecture/portable-backend.md §9 "怎麼寫新查詢".
import {
  Kysely,
  sql,
  type RawBuilder,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type QueryResult,
} from "kysely";
import { q } from "./db.js";
import type { DB } from "./dbSchema.generated.js";

class QConnection implements DatabaseConnection {
  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const { rows, rowCount } = await q(query.sql, [...query.parameters]);
    return { rows: rows as R[], ...(rowCount === null ? {} : { numAffectedRows: BigInt(rowCount) }) };
  }
  // eslint-disable-next-line require-yield
  async *streamQuery(): AsyncIterableIterator<never> {
    throw new Error("db.stream() is not supported: q() returns whole result sets");
  }
}

const connection = new QConnection();

/** One shared connection object: which client runs a statement is decided per call by q(), not by the driver. */
class QDriver implements Driver {
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> { return connection; }
  async beginTransaction(): Promise<void> {
    throw new Error("db.transaction() is not supported: open the transaction with withTransaction() or mutate(); db joins it");
  }
  async commitTransaction(): Promise<void> {}
  async rollbackTransaction(): Promise<void> {}
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

export const qDialect: Dialect = {
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new QDriver(),
  createIntrospector: (kysely) => new PostgresIntrospector(kysely),
  createQueryCompiler: () => new PostgresQueryCompiler(),
};

/** Typed SQL for every table. `await db.selectFrom("workspaces").select("id").where("slug", "=", "default").executeTakeFirst()`.
 *  Inside withTransaction()/mutate() it runs in that transaction; elsewhere on the pool. */
export const db = new Kysely<DB>({ dialect: qDialect });

/** SQL text that carries `$1…` placeholders, with the values they stand for, as one fragment of a `db` query:
 *  `.where(numberedSql(readableSpaceScopeSql(actor, "r", params), params))`. The builders in readPolicy.ts, spine/spaceAccess.ts,
 *  seenSql and notMutedSql write text that way (each appends its values to `params`); Kysely numbers its own parameters, so the text
 *  is cut at its placeholders and each one is bound again where it stands (a value used three times is sent three times;
 *  the statement means the same and PostgreSQL plans it with the real values either way). Number the placeholders from `$1`
 *  over the `params` given here, not over the whole statement. */
export function numberedSql<T = unknown>(text: string, params: readonly unknown[]): RawBuilder<T> {
  const parts = text.split(/\$(\d+)/);
  return sql<T>`${sql.join(parts.map((part, i) => {
    if (i % 2 === 0) return sql.raw(part);
    const n = Number(part);
    // A placeholder with no value would be bound as NULL and quietly change what the statement means.
    if (n < 1 || n > params.length) throw new Error(`numberedSql: $${n} has no value (${params.length} given)`);
    return sql`${params[n - 1]}`;
  }), sql.raw(""))}`;
}
