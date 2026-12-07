// 舊程式碰到新資料庫要拒絕啟動（升級／回退安全）。純函式部分不需要 Postgres；
// 資料庫部分只在 *_test 資料庫執行，而且每則用自己的乾淨資料庫（helpers/distSim/realNode.ts，從遷移好的範本複製），不碰共用測試資料庫：
// 「資料庫落後」那則會把最新一筆遷移重跑一次，而共用資料庫裡有別的測試檔收進來的別台裝置寫入（快照加入、收修改包），
// 最新的遷移若對這種節點本來就該拒絕（例如 260 拒絕握有別台寫入的節點），在共用資料庫上就會失敗，與遷移本身無關。
import { describe, it, expect, afterEach } from "vitest";
import { DatabaseNewerThanCodeError, migrate, q, unknownMigrationVersions } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";

describe("unknownMigrationVersions", () => {
  it("is empty when the database is current or behind (a normal upgrade)", () => {
    expect(unknownMigrationVersions(["001_a", "002_b"], ["001_a", "002_b"])).toEqual([]);
    expect(unknownMigrationVersions(["001_a"], ["001_a", "002_b", "003_c"])).toEqual([]);
    expect(unknownMigrationVersions([], ["001_a"])).toEqual([]);
  });

  it("lists versions the code has no file for, sorted", () => {
    expect(unknownMigrationVersions(["001_a", "135_z", "134_y"], ["001_a"])).toEqual(["134_y", "135_z"]);
  });
});

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);
const FUTURE = "999_from_a_newer_release";

describe.skipIf(!isTestDb)("migrate() against a database newer than this build (DB)", () => {
  const open: RealNode[] = [];
  afterEach(async () => { for (const node of open.splice(0)) await node.close(); });
  /** A clean database of its own, migrated as the template is: no other test file's rows in it. */
  const ownDatabase = async (name: string) => { const node = await RealNode.open(name); open.push(node); return node; };

  it("refuses to run and names the unknown version", async () => onNode(await ownDatabase("newer-than-code"), async () => {
    await migrate();
    await q(`INSERT INTO schema_migrations (version) VALUES ($1)`, [FUTURE]);
    await expect(migrate()).rejects.toMatchObject({
      name: "DatabaseNewerThanCodeError",
      unknownVersions: [FUTURE],
    });
    await expect(migrate()).rejects.toBeInstanceOf(DatabaseNewerThanCodeError);
  }), 120_000);

  it("still migrates normally when the database is behind", async () => onNode(await ownDatabase("behind-code"), async () => {
    await migrate();
    const { rows } = await q<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`);
    await q(`DELETE FROM schema_migrations WHERE version = $1`, [rows[0]!.version]);
    await expect(migrate()).resolves.toBeUndefined();
    const again = await q(`SELECT 1 FROM schema_migrations WHERE version = $1`, [rows[0]!.version]);
    expect(again.rows.length).toBe(1);
  }), 120_000);
});
