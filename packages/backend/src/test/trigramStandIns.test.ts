// On PGlite the pgroonga indexes of the migrations are replaced by pg_trgm stand-ins (dbMigrations.ts trigramStandInSql), made in the
// same transaction as the migration that makes the pgroonga index, so the stand-in exists exactly when what it is built on does.
// #2457: the stand-ins used to be made by a step after all migrations, which assumed every migration was applied. Migration 245's
// index is on its own function pdf_text_plain, so today's migrate() run with an older migration list (the old-copy tool: the database
// an older app left) failed with `function pdf_text_plain(text) does not exist` before it could make a single copy.
//
// Rounds: the first describe is pure and runs in every round. The second exists only when the driver is PGlite (the stand-ins are a
// PGlite thing; a real Postgres runs the migration files unchanged), so a real Postgres round has nothing to skip.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dbDriver, migrate, q } from "../db.js";
import { openPglite } from "../dbPglite.js";
import { listMigrations, trigramStandInSql, useMigrationSource } from "../dbMigrations.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";

const migrationDir = resolve(import.meta.dirname, "../../db/migrations");
const file = (version: string) => readFileSync(join(migrationDir, `${version}.sql`), "utf8");

describe("trigramStandInSql: the pg_trgm index that stands in for each pgroonga index of a migration", () => {
  it("is, for 001 and 245, the two indexes portable search reads (services/textSearch.ts)", () => {
    expect(trigramStandInSql(file("001_baseline")).trim())
      .toBe("CREATE INDEX IF NOT EXISTS content_nodes_trgm_idx ON content_nodes USING gin (title gin_trgm_ops, markdown gin_trgm_ops);");
    expect(trigramStandInSql(file("245_search_reads_pdf_text")).trim())
      .toBe("CREATE INDEX IF NOT EXISTS node_attributes_pdf_text_trgm_idx ON node_attributes USING gin (pdf_text_plain(value) gin_trgm_ops) WHERE key = 'pdf_text';");
  });

  it("is empty for a migration with no pgroonga index, and refuses one it cannot name a stand-in for", () => {
    expect(trigramStandInSql("CREATE INDEX IF NOT EXISTS a_idx ON a (b);")).toBe("");
    expect(() => trigramStandInSql("CREATE INDEX IF NOT EXISTS notes_search ON notes USING pgroonga (body);")).toThrow(/_pgroonga_idx/);
  });
});

if (dbDriver === "pglite") describe("migrate() on PGlite with the oldest supported copy's migrations, then today's", () => {
  let dir = "";
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("makes each stand-in with its migration: none for 245 while 245 is not applied, both after the upgrade", async () => {
    // An empty PGlite as a node of its own (the shared test template is already migrated).
    dir = mkdtempSync(join(tmpdir(), "trgm-stand-ins-"));
    const empty = await openPglite({ dataDir: "memory://" });
    const tar = join(dir, "empty.tar.gz");
    writeFileSync(tar, Buffer.from(await (await empty.dumpDataDir("gzip")).arrayBuffer()));
    await empty.close();
    const node = await RealNode.open("trgm-stand-ins", undefined, tar);
    const all = await listMigrations();
    // The oldest copy the old-copy tool makes (src/browser/makeOldCopy.ts, `old`): every migration from 192 on left out.
    const oldest = all.filter((m) => Number.parseInt(m.version, 10) < 192);
    const indexes = async () => (await q<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('content_nodes_trgm_idx', 'node_attributes_pdf_text_trgm_idx') ORDER BY 1`)).rows.map((r) => r.indexname);
    try {
      await onNode(node, async () => {
        useMigrationSource(async () => oldest);
        await migrate({ seedNativeActor: false });
        expect((await q(`SELECT 1 FROM pg_proc WHERE proname = 'pdf_text_plain'`)).rows).toHaveLength(0);
        expect(await indexes()).toEqual(["content_nodes_trgm_idx"]);

        useMigrationSource(async () => all);
        await migrate({ seedNativeActor: false });
        expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM schema_migrations`)).rows[0]!.n).toBe(all.length);
        expect((await q(`SELECT 1 FROM pg_proc WHERE proname = 'pdf_text_plain'`)).rows).toHaveLength(1);
        expect(await indexes()).toEqual(["content_nodes_trgm_idx", "node_attributes_pdf_text_trgm_idx"]);
      });
    } finally {
      useMigrationSource(async () => all);
      await node.close();
    }
  }, 120_000);
});
