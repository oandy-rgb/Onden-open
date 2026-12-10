// 永久刪除一則筆記時，掛在它上面的列（標籤、屬性……）要先找出來：讀它們留下什麼（readWhatHangsOnOwnPurge）、再告訴刪除記錄看過了什麼
// （holdWhatHangsOnOwnPurge）。找這些列要掃標記表裡每張表的 `*` 列鍵（spine/stampedMerge/dbRows.ts rowsHangingOn 的第二段），大工作區很貴，
// 而且這條路在產品上，交換開關關著也會跑。這裡數那段掃描：一次永久刪除裡，每張掛在筆記上的表只掃一次（hold 用 read 找到的列鍵，不再找一次）。
import { afterEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { pool } from "../db.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { threePeers } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const isTestDb = isTestDatabase();
const open: RealNode[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** 標記表的列鍵掃描（rowsHangingOn 的第二段）的文字：只有那裡這樣查。 */
const STAMP_KEY_SCAN = /SELECT DISTINCT row_key AS k FROM sync_stamps WHERE workspace_id = \$\d+ AND table_name = \$\d+ AND field = '\*'/;

/** 在 `fn` 期間，交易拿到的連線上每次標記表列鍵掃描是哪張表：表 → 次數。 */
async function countStampKeyScans(fn: () => Promise<void>): Promise<Map<string, number>> {
  const scans = new Map<string, number>();
  const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
  vi.spyOn(pool, "connect").mockImplementation((async () => {
    const client = await connect();
    const counted = Object.create(client) as pg.PoolClient;
    counted.query = ((text: unknown, params?: unknown[]) => {
      if (typeof text === "string" && STAMP_KEY_SCAN.test(text) && typeof params?.[1] === "string") scans.set(params[1], (scans.get(params[1]) ?? 0) + 1);
      return (client.query as (t: unknown, p?: unknown[]) => unknown)(text, params);
    }) as typeof client.query;
    counted.release = (...args: Parameters<typeof client.release>) => client.release(...args);
    return counted;
  }) as unknown as typeof pool.connect);
  try { await fn(); } finally { vi.restoreAllMocks(); }
  return scans;
}

describe.skipIf(!isTestDb)("a permanent delete scans the stamp table once per table whose rows hang on notes", () => {
  it("read and hold share what read found: each table once", async () => {
    const [a] = await threePeers(open);
    const note = await onNode(a!.node, async () => {
      const id = String((await a!.call("POST", "/api/nodes", { title: "要永久刪除的筆記", markdown: "", space_id: a!.space })).id);
      const tag = String((await a!.call("POST", "/api/tags", { name: "掛在上面的標籤" })).id);
      await a!.call("PUT", `/api/nodes/${id}/tags/${tag}`);
      await a!.call("PUT", `/api/nodes/${id}/attributes/owner`, { value: "掛在上面的值" });
      await a!.call("DELETE", `/api/nodes/${id}`);
      return id;
    });
    const scans = await onNode(a!.node, () => countStampKeyScans(async () => {
      const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
      await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    }));
    const hanging = UNIT_SOURCES.filter((s) => s.hangsOn && !s.goesWithNote && s.rows).map((s) => s.label).sort();
    expect(hanging, "the tables this counts").toContain("node_tags");
    expect(Object.fromEntries([...scans].sort(([x], [y]) => x.localeCompare(y))), "one scan per table per purge").toEqual(Object.fromEntries(hanging.map((l) => [l, 1])));
  }, 600_000);
});
