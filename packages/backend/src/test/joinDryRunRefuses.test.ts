// scripts/joinDryRun.ts migrates and fills the database it is given, so each half refuses any database but its own before it opens one: the export
// half a local Postgres copy named *_drill, the import half a fresh in-memory PGlite (never a server's database, never a desktop app's folder).
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const backendDir = resolve(import.meta.dirname, "../..");

async function dryRun(args: string[], env: Record<string, string | undefined>): Promise<{ code: number; stderr: string }> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, LOG_LEVEL: "warn", NODE_DISABLE_COMPILE_CACHE: "1", ONDEN_DB_DRIVER: undefined, ONDEN_PGLITE_DIR: undefined, DATABASE_URL: undefined, ...env };
  for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
  try { await run("npx", ["tsx", "scripts/joinDryRun.ts", ...args], { cwd: backendDir, env: childEnv, timeout: 120_000 }); return { code: 0, stderr: "" }; }
  catch (e) { const x = e as { code?: number; stderr?: string }; return { code: x.code ?? -1, stderr: x.stderr ?? "" }; }
}

describe("the dry-run join refuses any database but its own", () => {
  it("import: a server's database (Postgres) and a PGlite folder on disk are refused, exit 2", async () => {
    for (const env of [{ DATABASE_URL: "postgres://onden@localhost:5432/onden" }, { ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "/tmp/somebody-s-onden-data" }]) {
      const r = await dryRun(["import", "/nonexistent"], env);
      expect(r, JSON.stringify(env)).toMatchObject({ code: 2 });
      expect(r.stderr).toMatch(/only on a fresh in-memory PGlite/);
    }
  }, 240_000);

  it("export: a database that is not a local *_drill copy is refused, exit 2", async () => {
    const r = await dryRun(["export", "/nonexistent"], { DATABASE_URL: "postgres://onden@db.example:5432/onden" });
    expect(r.code).toBe(2);
  }, 120_000);
});
