// Eg-walker 第 1 步的量測（docs/architecture/proposals/eg-walker-step1-2026-12-13.md 第 3 節）：今天一次存檔花多少，第 1 步每次存檔多花多少。
// 走真的存檔路徑（PATCH /api/nodes/:id，帶編輯器的 body_change 與 base_markdown，和 lib/data/noteWriter.ts 送的一樣），在一個空的測試資料庫上：
//   今天：每次存檔的時間（中位數）、寫入的列數（pg_stat_user_tables）、資料庫多了幾位元組（每張使用者資料表 pg_total_relation_size 的總和）。
//   第 1 步多出來的：驗證編輯器的 ChangeSet（CPU）＋在一張原型表 body_edits_probe 寫一列（第 2 節的欄位），同一筆交易裡做，量時間、列數、位元組。
// 原型表只建在這個測試資料庫；產品程式一行都沒動。時間只印不斷言（共用機器會拉長）。
// 執行（要一個名字以 _test 結尾的空 Postgres 資料庫）：
//   cd packages/backend && DATABASE_URL=postgres://…/onden_step1_test npx vitest run --config ../../docs/research/eg-walker-bench/bench/src/step1/vitest.step1.config.ts
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { ChangeSet, Text } from "@codemirror/state";
import { q } from "../../../../../../packages/backend/src/db.js";
import { RealNode, onNode } from "../../../../../../packages/backend/src/test/helpers/distSim/realNode.js";
import { awaitCountsOfEveryConnection } from "../../../../../../packages/backend/src/test/helpers/statisticsOfEveryConnection.js";
import { buildSourceWorld, openNode } from "../../../../../../packages/backend/src/test/helpers/stampedWorld.js";
import { peerOf } from "../../../../../../packages/backend/src/test/helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

// Real prose (the end text of the seph-blog1 trace, 56 KB, fetched by scripts/fetch-data.sh): a synthetic text of a few repeated sentences
// compresses far better than notes do, which would make today's per-save blob look small. Longer notes repeat it with a counter per paragraph.
const PROSE: string = JSON.parse(gunzipSync(readFileSync(new URL("../../data/seph-blog1.json.gz", import.meta.url))).toString("utf8")).endContent;
function body(kb: number): string {
  let out = "", round = 0;
  while (Buffer.byteLength(out) < kb * 1024) out += PROSE.split("\n\n").map((p, i) => `${p} [${round}.${i}]`).join("\n\n") + "\n\n", round++;
  return out.slice(0, kb * 1024);
}
/** One save as the trace replay finds it typical (traceVolume.ts: one or two places, a few dozen characters): a word typed in the middle, one deleted near the end. */
function edit(text: string, k: number): { after: string; changes: unknown } {
  const at = Math.floor(text.length * ((k * 37) % 100) / 100);
  const ins = `（第${k}次補充：排程與記憶體）`;
  const delAt = Math.max(at + 1, text.length - 200), del = 6;
  const cs = ChangeSet.of([{ from: at, insert: ins }, { from: delAt, to: delAt + del }], text.length);
  return { after: cs.apply(Text.of(text.split("\n"))).toString(), changes: cs.toJSON() };
}
async function stats(): Promise<{ written: number; bytes: number }> {
  await awaitCountsOfEveryConnection();
  const r = (await q<{ w: string; b: string }>(`SELECT (sum(n_tup_ins) + sum(n_tup_upd) + sum(n_tup_del))::text AS w, sum(pg_total_relation_size(relid))::text AS b FROM pg_stat_user_tables`)).rows[0]!;
  return { written: Number(r.w), bytes: Number(r.b) };
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const PROBE = `CREATE TABLE IF NOT EXISTS body_edits_probe (
  workspace_id uuid NOT NULL, note_id uuid NOT NULL, origin text NOT NULL, seq bigint NOT NULL, gen integer NOT NULL DEFAULT 1,
  version_key text NOT NULL, parents text[] NOT NULL, source text NOT NULL, ops text NOT NULL, ops_utf16 integer NOT NULL,
  PRIMARY KEY (note_id, origin, seq))`;
const PROBE_IDX = `CREATE INDEX IF NOT EXISTS body_edits_probe_at ON body_edits_probe (workspace_id, origin, seq)`;

type Row = { kb: number; saves: number; todayMs: number; todayRowsWritten: number; todayBytes: number; step1Ms: number; step1RowsWritten: number; opsBytesMedian: number; step1RowBytes: number; blobBytesPerSave: number };
const results: Row[] = [];

describe.skipIf(!isTestDb)("Eg-walker step 1: what a save costs today and what storing its edit adds", () => {
  for (const kb of [5, 50, 200]) {
    it(`${kb} KB note, ${15} saves`, async () => {
      const node = await openNode("step1");
      open.push(node);
      const world = await buildSourceWorld(node);
      const a = peerOf("A", node, world);
      await onNode(node, async () => {
        let text = body(kb);
        const note = (await a.call("POST", "/api/nodes", { title: `量測 ${kb} KB`, markdown: text, space_id: a.space })).id as string;
        await q(PROBE); await q(PROBE_IDX); await q(`ANALYZE`);
        const ws = (await q<{ w: string }>(`SELECT workspace_id::text AS w FROM content_nodes WHERE id = $1`, [note])).rows[0]!.w;
        const todayMs: number[] = [], stepMs: number[] = [], opsBytes: number[] = [];
        let todayW = 0, todayB = 0, stepW = 0, n = 0;
        for (let k = 0; k < 17; k++) {
          const e = edit(text, k);
          const s0 = await stats(); const t0 = performance.now();
          await a.call("PATCH", `/api/nodes/${note}`, { markdown: e.after, base_markdown: text, body_change: { changes: e.changes, device: "web-measure" } });
          const dt = performance.now() - t0; const s1 = await stats();
          // step 1: verify the set against the body it replaced, then one row, in one transaction (what the save's own transaction would add)
          const t1 = performance.now();
          const cs = ChangeSet.fromJSON(e.changes);
          expect(cs.apply(Text.of(text.split("\n"))).toString()).toBe(e.after);
          const ops = JSON.stringify(e.changes);
          await q("BEGIN");
          await q(`INSERT INTO body_edits_probe (workspace_id, note_id, origin, seq, version_key, parents, source, ops, ops_utf16) VALUES ($1, $2, $3, $4, $5, $6, 'editor', $7, $8)`,
            [ws, note, "f0e1d2c3-b4a5-4697-8899-aabbccddeeff", 1000 + k, `s:f0e1:${1000 + k}:1`, [`s:f0e1:${999 + k}:1`], ops, cs.newLength]);
          await q("COMMIT");
          const dt1 = performance.now() - t1; const s2 = await stats();
          // an empty transaction on the same connection, so only the row's own cost remains
          const t2 = performance.now(); await q("BEGIN"); await q("SELECT 1"); await q("COMMIT"); const empty = performance.now() - t2;
          if (k >= 2) {
            todayMs.push(dt); todayW += s1.written - s0.written; todayB += s1.bytes - s0.bytes;
            stepMs.push(Math.max(0, dt1 - empty)); stepW += s2.written - s1.written; opsBytes.push(Buffer.byteLength(ops)); n++;
          }
          text = e.after;
        }
        // the probe table's pages grow 8 KB at a time: the row's own size (with its tuple header) is the honest per-save number
        const rowBytes = Number((await q<{ b: string }>(`SELECT round(avg(pg_column_size(p.*)))::text AS b FROM body_edits_probe p WHERE note_id = $1`, [note])).rows[0]!.b);
        // what today's version of each save stores: the whole text as a blob, as PostgreSQL keeps it (compressed when long)
        const blobBytes = Number((await q<{ b: string }>(`SELECT round(avg(pg_column_size(b.content)))::text AS b FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1`, [note])).rows[0]!.b);
        const row: Row = { kb, saves: n, todayMs: +median(todayMs).toFixed(1), todayRowsWritten: Math.round(todayW / n), todayBytes: Math.round(todayB / n),
          step1Ms: +median(stepMs).toFixed(2), step1RowsWritten: Math.round(stepW / n), opsBytesMedian: median(opsBytes), step1RowBytes: rowBytes, blobBytesPerSave: blobBytes };
        console.log(`[step1 save cost] ${JSON.stringify(row)}`);
        results.push(row);
        writeFileSync(new URL("../../out/step1-save-cost.json", import.meta.url), JSON.stringify({ measuredAt: new Date().toISOString(), database: "local PostgreSQL, empty test database", results }, null, 2) + "\n");
      });
    }, 600_000);
  }
});
