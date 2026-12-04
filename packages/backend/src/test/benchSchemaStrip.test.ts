// The bench seeds a plain Postgres 16 from db/schema.sql minus what it cannot load (packages/backend/scripts/bench/common.ts).
// A migration that adds a pgroonga index must not break the seed: the strip goes through portableMigrationSql, and this
// reads the real schema.sql, so the next such index is covered without anyone listing it.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { SCHEMA_PATH, stripSchemaSql } from "../../scripts/bench/common.js";

describe("the bench's schema for a Postgres without pgroonga or pgvector", () => {
  it("keeps nothing of pgroonga or the vector type from db/schema.sql", async () => {
    const stripped = stripSchemaSql(await readFile(SCHEMA_PATH, "utf-8"));
    expect(stripped).not.toMatch(/USING\s+pgroonga/i);
    expect(stripped).not.toMatch(/CREATE EXTENSION[^;]*\b(pgroonga|vector)\b/i);
    expect(stripped).not.toMatch(/USING\s+hnsw/i);
    expect(stripped).not.toMatch(/public\.vector\(/);
    // A comment on an extension that is no longer created fails the load ("extension … does not exist").
    expect(stripped).not.toMatch(/COMMENT ON EXTENSION (age|pgroonga|pg_stat_statements|vector)\b/);
    // The rest of the schema is still there (the strip removes statements, not tables).
    expect(stripped).toMatch(/CREATE TABLE public\.node_attributes/);
  });

  it("drops an index on an expression, the shape migration 245 added", () => {
    const sql = "CREATE INDEX IF NOT EXISTS x_idx ON node_attributes USING pgroonga (pdf_text_plain(value)) WHERE key = 'pdf_text';\nSELECT 1;";
    expect(stripSchemaSql(sql).trim()).toBe("SELECT 1;");
  });
});
