// Eg-walker 第 1 步第 1 批的驗收第④點（docs/architecture/proposals/eg-walker-step1-2026-12-13.md 第 3.2 節的量法、第 4 節）：真的存檔路徑上，
// 修改紀錄（services/bodyEdits.ts、migration 307）讓每次存檔多花多少時間、多寫幾列、一列多大。
// 和 saveCost.measure.ts 同一份內文（seph-blog1 的真實英文，5／50／200 KB）、同一種修改（中間插一段、近尾刪 6 個字）、同一個入口（PATCH /api/nodes/:id，
// 帶 base_markdown 與 body_change），前 2 次暖機。差別：這裡不另建原型表，量的是產品本身；要比「沒有修改紀錄」，在 origin/sync/next 的工作樹上跑同一個檔
// （那裡沒有 note_body_edits，只量今天），兩邊交替跑，比中位數。LABEL 標出是哪一邊，結果寫到 out/step1-edit-log-cost.json（同一個檔，各輪各一筆）。
// BASED_ON=1：像第 2 批之後的編輯器，每次存檔另帶 based_on_version（第一次是這則筆記目前最新的 body 版本，之後是上一次存檔回應的 body_version）；
// 沒設就和第 1 批的量法一樣不帶。每次存檔另記「往返資料庫的語句數」（helpers/transactionsOf.ts：存檔開的每筆交易裡的語句，不含 BEGIN／COMMIT）。
// 執行（要一個名字以 _test 結尾的空 Postgres 資料庫；ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test 則量嵌入式的）：
//   cd packages/backend && LABEL=edit-log DATABASE_URL=postgres://…/onden_step1_test npx vitest run --config ../../docs/research/eg-walker-bench/bench/src/step1/vitest.step1.config.ts editLogCost
import { afterEach, describe, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { ChangeSet, Text } from "@codemirror/state";
import { q, withTransaction } from "../../../../../../packages/backend/src/db.js";
import { RealNode, onNode } from "../../../../../../packages/backend/src/test/helpers/distSim/realNode.js";
import { awaitCountsOfEveryConnection } from "../../../../../../packages/backend/src/test/helpers/statisticsOfEveryConnection.js";
import { buildSourceWorld, openNode } from "../../../../../../packages/backend/src/test/helpers/stampedWorld.js";
import { peerOf } from "../../../../../../packages/backend/src/test/helpers/stampedBundleWorld.js";
import { transactionsOf } from "../../../../../../packages/backend/src/test/helpers/transactionsOf.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const LABEL = process.env.LABEL ?? "unlabelled";
const SAVES = Number(process.env.SAVES ?? 40);
const BASED_ON = process.env.BASED_ON === "1";
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const PROSE: string = JSON.parse(gunzipSync(readFileSync(new URL("../../data/seph-blog1.json.gz", import.meta.url))).toString("utf8")).endContent;
function body(kb: number): string {
  let out = "", round = 0;
  while (Buffer.byteLength(out) < kb * 1024) out += PROSE.split("\n\n").map((p, i) => `${p} [${round}.${i}]`).join("\n\n") + "\n\n", round++;
  return out.slice(0, kb * 1024);
}
function edit(text: string, k: number): { after: string; changes: unknown } {
  const at = Math.floor(text.length * ((k * 37) % 100) / 100);
  const ins = `（第${k}次補充：排程與記憶體）`;
  const delAt = Math.max(at + 1, text.length - 200), del = 6;
  const cs = ChangeSet.of([{ from: at, insert: ins }, { from: delAt, to: delAt + del }], text.length);
  return { after: cs.apply(Text.of(text.split("\n"))).toString(), changes: cs.toJSON() };
}
async function written(): Promise<number> {
  await awaitCountsOfEveryConnection();
  return Number((await q<{ w: string }>(`SELECT (sum(n_tup_ins) + sum(n_tup_upd) + sum(n_tup_del))::text AS w FROM pg_stat_user_tables`)).rows[0]!.w);
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const OUT = process.env.OUT ? new URL(`file://${process.env.OUT}`) : new URL("../../out/step1-edit-log-cost.json", import.meta.url);

describe.skipIf(!isTestDb)("Eg-walker step 1, batch 1: what the edit log adds to a save", () => {
  for (const kb of [5, 50, 200]) {
    it(`${kb} KB note, ${SAVES} saves (${LABEL})`, async () => {
      const node = await openNode("step1-log"); open.push(node);
      const world = await buildSourceWorld(node);
      const a = peerOf("A", node, world);
      await onNode(node, async () => {
        let text = body(kb);
        const note = (await a.call("POST", "/api/nodes", { title: `量測 ${kb} KB`, markdown: text, space_id: a.space })).id as string;
        await q(`ANALYZE`);
        const ms: number[] = [], logMs: number[] = [], stmts: number[] = [];
        let rows = 0, n = 0;
        // the version the next save is based on (BASED_ON): the note's newest body version now, then what each save's answer says
        let baseKey: string | undefined = BASED_ON
          ? (await q<{ key: string }>(`SELECT version_key AS key FROM note_versions WHERE note_id = $1 AND unit = 'body' ORDER BY clock_wall DESC NULLS LAST, clock_counter DESC NULLS LAST LIMIT 1`, [note])).rows[0]!.key
          : undefined;
        // The edit log's own time, measured directly (the difference of two medians above is within the machine's noise): after each save, its edit
        // row is taken out and the same call (services/bodyEdits.ts recordBodyEdits, savepoint and all) runs again in a transaction of its own under
        // the save's stamp, minus an empty transaction on the same connection. Only where the module exists (not on the base branch).
        const bodyEdits = await import("../../../../../../packages/backend/src/services/bodyEdits.js").catch(() => null);
        for (let k = 0; k < SAVES + 2; k++) {
          const e = edit(text, k);
          const w0 = await written(); const t0 = performance.now();
          const { result: saved, txs } = await transactionsOf(() => a.call("PATCH", `/api/nodes/${note}`,
            { markdown: e.after, base_markdown: text, ...(baseKey ? { based_on_version: baseKey } : {}), body_change: { changes: e.changes, device: "web-measure" } }));
          const dt = performance.now() - t0; const w1 = await written();
          if (k >= 2) { ms.push(dt); rows += w1 - w0; n++; stmts.push(txs.reduce((s, t) => s + t.statements, 0)); }
          const usedBase = baseKey;
          if (BASED_ON) baseKey = (saved as { body_version?: string }).body_version;
          if (bodyEdits && k >= 2) {
            const v = (await q<{ key: string; origin: string; seq: string }>(`SELECT v.version_key AS key, p.origin, p.seq::text AS seq FROM note_versions v
              JOIN note_version_positions p ON p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key
              WHERE v.note_id = $1 AND v.unit = 'body' ORDER BY v.clock_wall DESC, v.clock_counter DESC LIMIT 1`, [note])).rows[0]!;
            await q(`DELETE FROM note_body_edits WHERE note_id = $1 AND version_key = $2`, [note, v.key]);
            const ws = (await q<{ w: string }>(`SELECT workspace_id::text AS w FROM content_nodes WHERE id = $1`, [note])).rows[0]!.w;
            const te = performance.now(); await withTransaction(async () => { await q("SELECT 1"); }); const empty = performance.now() - te;
            const tl = performance.now();
            await withTransaction(async () => {
              await q(`SELECT set_config(sync_stamp_setting($1::uuid), jsonb_build_object('origin', $2::text, 'seq', $3::bigint)::text, true)`, [ws, v.origin, v.seq]);
              await bodyEdits.recordBodyEdits({ workspaceId: ws, noteId: note, stored: e.after, previous: text, base: text,
                ...(usedBase ? { basedOn: usedBase } : {}), bodyChange: { changes: e.changes, device: "web-measure" }, system: false });
            });
            logMs.push(Math.max(0, performance.now() - tl - empty));
            if ((await q(`SELECT 1 FROM note_body_edits WHERE note_id = $1 AND version_key = $2`, [note, v.key])).rows.length !== 1) throw new Error("the edit was not written again");
          }
          text = e.after;
        }
        const hasLog = (await q(`SELECT 1 FROM pg_class WHERE relname = 'note_body_edits'`)).rows.length > 0;
        const log = hasLog ? (await q<{ n: string; b: string; ops: string; typed: string }>(
          `SELECT count(*)::text AS n, round(avg(pg_column_size(e.*)))::text AS b, round(avg(pg_column_size(e.ops)))::text AS ops,
                  count(*) FILTER (WHERE source = 'typed')::text AS typed FROM note_body_edits e WHERE note_id = $1`, [note])).rows[0]! : null;
        const row = { label: LABEL, basedOn: BASED_ON, kb, saves: n, msMedian: +median(ms).toFixed(2), msMin: +Math.min(...ms).toFixed(2), msMax: +Math.max(...ms).toFixed(2), statementsPerSave: +(stmts.reduce((s, x) => s + x, 0) / stmts.length).toFixed(1), msMean: +(ms.reduce((s, x) => s + x, 0) / n).toFixed(2), rowsWrittenPerSave: +(rows / n).toFixed(2),
          ...(logMs.length ? { editLogMsMedian: +median(logMs).toFixed(2), editLogMsP95: +[...logMs].sort((x, y) => x - y)[Math.floor(logMs.length * 0.95)]!.toFixed(2) } : {}),
          ...(log ? { editRows: Number(log.n), editRowsTyped: Number(log.typed), editRowBytes: Number(log.b), opsBytes: Number(log.ops) } : {}) };
        console.log(`[step1 edit log cost] ${JSON.stringify(row)}`);
        const prior = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) as { runs: unknown[] } : { runs: [] };
        writeFileSync(OUT, JSON.stringify({ database: process.env.MEASURE_DATABASE ?? "PostgreSQL, empty test database", runs: [...prior.runs, { at: new Date().toISOString(), ...row }] }, null, 2) + "\n");
      });
    }, 900_000);
  }
});
