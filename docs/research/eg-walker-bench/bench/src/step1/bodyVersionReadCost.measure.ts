// Eg-walker 第 1 步第 2 批：讀取路徑上「這段文字是哪一版」（body_version，services/bodyVersionSql.ts）的成本。
// 量三件事，各自「加這個欄位前（main）／後（這條分支）」，數字以讀的區塊數與時間為準：
//   ① 一則 200 KB、約 3,000 個 body 版本的筆記：單筆讀取（GET /api/nodes/:id 用的那句，services/nodeReads.ts getLiveNodeRow）與同步增量讀它那一列
//      （services/sync/delta.ts buildSyncDelta），每一句另跑 EXPLAIN (ANALYZE, BUFFERS)；
//   ② 2,000 則、每則約 5 KB 的完整（帶內文）啟動資料（services/sync/bootstrap.ts buildBootstrap，slimBodies:false）；
//   ③ 同一份資料再各加 EXTRA 個版本（②的每則筆記）：看成本隨版本數長多少；
//   ④ 一則筆記的文字和另外 SAME 則筆記一樣（範本、空筆記）：用內容雜湊找版本時會碰到的列數。
// 版本列是直接塞的（`g:` 開頭的鍵，內容雜湊是假的、沒有對應的內文）：讀取只看 note_versions 的列，不看內文；現在這一版（最新的）是真的存檔鑄的。
// 同一個檔在 main 與分支各跑一次；分支上另外在同一輪裡跑「把欄位拿掉」的對照句（BASELINE_IN_RUN）。
//   ANALYZE=1：資料塞完後跑 ANALYZE（正式站有 autovacuum）；0：不跑（嵌入式資料庫沒有，統計資料是空的）。
// 執行（PGlite；要一個名字以 _test 結尾的 DATABASE_URL）：
//   cd packages/backend && ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test LABEL=branch ANALYZE=1 OUT=/tmp/x.json \
//     npx vitest run --config ../../docs/research/eg-walker-bench/bench/src/step1/vitest.step1.config.ts bodyVersionReadCost
import { afterEach, describe, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { q } from "../../../../../../packages/backend/src/db.js";
import { RealNode, onNode } from "../../../../../../packages/backend/src/test/helpers/distSim/realNode.js";
import { buildSourceWorld, openNode } from "../../../../../../packages/backend/src/test/helpers/stampedWorld.js";
import { peerOf } from "../../../../../../packages/backend/src/test/helpers/stampedBundleWorld.js";
import { nodeRowColumnsSql, nodeEventMetaJoinSql } from "../../../../../../packages/backend/src/services/nodeRowProjection.js";
import { liveNodeSql } from "../../../../../../packages/backend/src/spine/nodeSql.js";
import { buildSyncDelta } from "../../../../../../packages/backend/src/services/sync/delta.js";
import { buildBootstrap } from "../../../../../../packages/backend/src/services/sync/bootstrap.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const LABEL = process.env.LABEL ?? "unlabelled";
const VERSIONS = Number(process.env.VERSIONS ?? 3000);
const NOTES = Number(process.env.NOTES ?? 2000);
const EXTRA = Number(process.env.EXTRA ?? 20);
const SAME = Number(process.env.SAME ?? 2000);
const READS = Number(process.env.READS ?? 30);
const BOOT_RUNS = Number(process.env.BOOT_RUNS ?? 5);
const DO_ANALYZE = process.env.ANALYZE === "1";
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const PROSE: string = JSON.parse(gunzipSync(readFileSync(new URL("../../data/seph-blog1.json.gz", import.meta.url))).toString("utf8")).endContent;
function body(bytes: number, salt: string): string {
  let out = "", round = 0;
  while (Buffer.byteLength(out) < bytes) out += PROSE.split("\n\n").map((p, i) => `${p} [${salt}.${round}.${i}]`).join("\n\n") + "\n\n", round++;
  return out.slice(0, bytes);
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const OUT = process.env.OUT ? new URL(`file://${process.env.OUT}`) : new URL("../../out/step1-body-version-read-cost.json", import.meta.url);

/** `fn` run `n` times (the first run is a warm-up and not counted): the times in ms. */
async function timed(n: number, fn: () => Promise<unknown>): Promise<number[]> {
  await fn();
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); ms.push(performance.now() - t); }
  return ms;
}
const shape = (ms: number[]) => ({ median: +median(ms).toFixed(2), min: +Math.min(...ms).toFixed(2), max: +Math.max(...ms).toFixed(2) });

/** EXPLAIN (ANALYZE, BUFFERS) of one statement: the buffers its plan touched (hit + read), the execution time, and the lines naming note_versions. */
async function explain(sqlText: string, params: unknown[]): Promise<{ buffers: number; execMs: number; versionsPlan: string[]; plan: string[] }> {
  const rows = (await q<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING ON) ${sqlText}`, params)).rows.map((r) => r["QUERY PLAN"]);
  // the first "Buffers:" line is the top node's total
  const top = rows.find((l) => /Buffers:/.test(l)) ?? "";
  const buffers = [...top.matchAll(/(?:hit|read)=(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0);
  const execMs = Number(/Execution Time: ([\d.]+) ms/.exec(rows.join("\n"))?.[1] ?? NaN);
  return { buffers, execMs, versionsPlan: rows.filter((l) => /note_versions/.test(l)).map((l) => l.trim()), plan: rows };
}

describe.skipIf(!isTestDb)("Eg-walker step 1, batch 2: what body_version adds to a read", () => {
  it(`one 200 KB note with ${VERSIONS} body versions (${LABEL})`, async () => {
    const node = await openNode("step1-read-one"); open.push(node);
    const world = await buildSourceWorld(node);
    const a = peerOf("A", node, world);
    await onNode(node, async () => {
      let text = body(200 * 1024, "0");
      const note = (await a.call("POST", "/api/nodes", { title: "量測 200 KB 多版本", markdown: text, space_id: a.space })).id as string;
      // three real saves (the newest version is a real one, with the text the note holds)
      for (let k = 1; k <= 3; k++) {
        const at = Math.floor(text.length * 0.4);
        const after = text.slice(0, at) + `（第${k}次補充）` + text.slice(at);
        await a.call("PATCH", `/api/nodes/${note}`, { markdown: after, base_markdown: text });
        text = after;
      }
      // the history of a note that was written a lot: VERSIONS more rows, older than the real ones, each its own text (a fake hash)
      const gen = Number((await q<{ g: string }>(`SELECT max(gen)::text AS g FROM note_versions WHERE note_id = $1`, [note])).rows[0]!.g);
      await q(`INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, clock_wall, clock_counter, ordinal, recorded_by, author_kind, gen)
               SELECT $1::uuid, $2::uuid, 'body', 'g:synthetic-' || i, 'updated', 'x', encode(sha256(convert_to('synthetic ' || i, 'UTF8')), 'hex'),
                      '2026-01-01T00:00:00.000000Z', 1000 + i, 0, 0, 'synthetic', 'person', $3::int
                 FROM generate_series(1, $4::int) i`, [world.ws, note, gen, VERSIONS]);
      if (DO_ANALYZE) await q(`ANALYZE`);
      const versions = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [note])).rows[0]!.n);

      // ① the single read (GET /api/nodes/:id: getLiveNodeRow) and the delta row
      // the statement this tree runs for GET /api/nodes/:id: the projection alone (main), the projection with the column in it (the first version of batch 2), or
      // the projection wrapped to add the column for this one row (services/nodeReads.ts getLiveNodeRow)
      const plainSql = `SELECT ${nodeRowColumnsSql("n")} FROM content_nodes n ${nodeEventMetaJoinSql("n")} WHERE n.workspace_id = $1 AND n.id = $2 AND ${liveNodeSql("n")}`;
      const inProjection = /AS body_version/.test(plainSql);
      const own = (await import("../../../../../../packages/backend/src/services/bodyVersionSql.js").catch(() => null)) as { BODY_VERSION_OF_ROW_R?: string } | null;
      const wrapped = own?.BODY_VERSION_OF_ROW_R ? `SELECT r.*, ${own.BODY_VERSION_OF_ROW_R} AS body_version FROM (${plainSql}) r` : null;
      const readSql = inProjection ? plainSql : wrapped ?? plainSql;
      const single = shape(await timed(READS, () => a.call("GET", `/api/nodes/${note}`)));
      const singleSql = shape(await timed(READS, () => q(readSql, [world.ws, note])));
      const singleExplain = await explain(readSql, [world.ws, note]);
      // the same statement without the version column, in the same run
      let baseline: { sql: ReturnType<typeof shape>; buffers: number; execMs: number } | null = null;
      const withVersion = inProjection || wrapped !== null;
      if (withVersion) {
        const without = inProjection ? plainSql.replace(/, \(SELECT v\.version_key FROM note_versions v[\s\S]*?LIMIT 1\) AS body_version/, "") : plainSql;
        if (/body_version/.test(without)) throw new Error("could not take the version column out of the statement");
        const e = await explain(without, [world.ws, note]);
        baseline = { sql: shape(await timed(READS, () => q(without, [world.ws, note]))), buffers: e.buffers, execMs: e.execMs };
      }
      const since = Number((await q<{ m: string }>(`SELECT COALESCE(max(id), 0)::text AS m FROM domain_events WHERE workspace_id = $1`, [world.ws])).rows[0]!.m);
      await a.call("PATCH", `/api/nodes/${note}`, { title: "量測 200 KB 多版本（改標題）" });
      const delta = shape(await timed(READS, async () => {
        const d = await buildSyncDelta(world.owner, world.ws, { since, known: [] }) as { nodes?: { upsert?: Array<{ id: string }> } };
        if (!d.nodes?.upsert?.some((n) => n.id === note)) throw new Error("the delta did not carry the note");
      }));
      const row = { label: LABEL, part: "one-note", analyze: DO_ANALYZE, bodyBytes: text.length, versions, hasColumn: withVersion, singleRoute: single, singleSql, singleBuffers: singleExplain.buffers, singleExecMs: singleExplain.execMs,
        singleVersionsPlan: singleExplain.versionsPlan, baselineInRun: baseline, delta };
      console.log(`[body version read cost] ${JSON.stringify(row)}`);
      console.log(`[body version read cost] plan of the single read:\n${singleExplain.plan.join("\n")}`);
      record(row);
    });
  }, 1_800_000);

  it(`${NOTES} notes of about 5 KB, full bootstrap, ${EXTRA} extra versions each (${LABEL})`, async () => {
    const node = await openNode("step1-read-boot"); open.push(node);
    const world = await buildSourceWorld(node);
    const a = peerOf("A", node, world);
    await onNode(node, async () => {
      for (let i = 0; i < NOTES; i++) await a.call("POST", "/api/nodes", { title: `量測 ${i}`, markdown: body(5 * 1024, String(i)), space_id: a.space });
      const bootOnce = () => buildBootstrap(world.owner, world.ws, { slimBodies: false });
      const check = (await bootOnce()) as { nodes: Array<{ markdown: string; body_version?: string | null }> };
      const big = check.nodes.filter((n) => n.markdown.length > 4000).length;
      const noteRows = (await q<{ n: string }>(`SELECT count(*)::text AS n FROM note_versions WHERE unit = 'body'`)).rows[0]!.n;
      if (DO_ANALYZE) await q(`ANALYZE`);
      const plain = shape(await timed(BOOT_RUNS, bootOnce));
      const withBodyVersion = check.nodes.filter((n) => typeof n.body_version === "string").length;
      if (EXTRA > 0) {
        const gens = `SELECT n.id, n.workspace_id, COALESCE((SELECT max(v.gen) FROM note_versions v WHERE v.note_id = n.id), 1) AS gen FROM content_nodes n WHERE n.workspace_id = $1 AND n.markdown LIKE '%[%'`;
        await q(`INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, clock_wall, clock_counter, ordinal, recorded_by, author_kind, gen)
                 SELECT g.workspace_id, g.id, 'body', 'g:synthetic-' || i, 'updated', 'x', encode(sha256(convert_to('synthetic ' || g.id || i, 'UTF8')), 'hex'),
                        '2026-01-01T00:00:00.000000Z', 1000 + i, 0, 0, 'synthetic', 'person', g.gen
                   FROM (${gens}) g CROSS JOIN generate_series(1, $2::int) i`, [world.ws, EXTRA]);
        if (DO_ANALYZE) await q(`ANALYZE`);
      }
      const worn = EXTRA > 0 ? shape(await timed(BOOT_RUNS, bootOnce)) : null;
      const row = { label: LABEL, part: "bootstrap", analyze: DO_ANALYZE, notes: NOTES, notesOfAbout5KB: big, versionsPerNoteBefore: +(Number(noteRows) / NOTES).toFixed(2), extra: EXTRA, bootstrap: plain, bootstrapWithExtraVersions: worn, nodesCarryingBodyVersion: withBodyVersion };
      console.log(`[body version read cost] ${JSON.stringify(row)}`);
      record(row);
    });
  }, 3_600_000);

  // The text many notes share (a template, an empty note): the version is found by the hash of the text, so the notes holding that text are the rows the look-up may meet.
  it(`one read of a note whose text ${SAME} other notes hold too (${LABEL})`, async () => {
    const node = await openNode("step1-read-same"); open.push(node);
    const world = await buildSourceWorld(node);
    const a = peerOf("A", node, world);
    await onNode(node, async () => {
      let last = "";
      for (let i = 0; i < SAME; i++) last = (await a.call("POST", "/api/nodes", { title: `同文 ${i}`, markdown: "# 範本\n\n同一段文字", space_id: a.space })).id as string;
      if (DO_ANALYZE) await q(`ANALYZE`);
      const plainSql = `SELECT ${nodeRowColumnsSql("n")} FROM content_nodes n ${nodeEventMetaJoinSql("n")} WHERE n.workspace_id = $1 AND n.id = $2 AND ${liveNodeSql("n")}`;
      const own = (await import("../../../../../../packages/backend/src/services/bodyVersionSql.js").catch(() => null)) as { BODY_VERSION_OF_ROW_R?: string } | null;
      const readSql = own?.BODY_VERSION_OF_ROW_R ? `SELECT r.*, ${own.BODY_VERSION_OF_ROW_R} AS body_version FROM (${plainSql}) r` : plainSql;
      const route = shape(await timed(READS, () => a.call("GET", `/api/nodes/${last}`)));
      const sqlMs = shape(await timed(READS, () => q(readSql, [world.ws, last])));
      const e = await explain(readSql, [world.ws, last]);
      const base = shape(await timed(READS, () => q(plainSql, [world.ws, last])));
      const row = { label: LABEL, part: "same-text", analyze: DO_ANALYZE, notesWithTheText: SAME, hasColumn: readSql !== plainSql, singleRoute: route, singleSql: sqlMs, singleBuffers: e.buffers, singleExecMs: e.execMs,
        singleVersionsPlan: e.versionsPlan, withoutColumnSql: base };
      console.log(`[body version read cost] ${JSON.stringify(row)}`);
      record(row);
    });
  }, 1_800_000);
});

function record(row: Record<string, unknown>): void {
  const prior = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) as { runs: unknown[] } : { runs: [] };
  writeFileSync(OUT, JSON.stringify({ database: process.env.MEASURE_DATABASE ?? "PGlite (embedded PostgreSQL), empty test database", runs: [...prior.runs, { at: new Date().toISOString(), ...row }] }, null, 2) + "\n");
}
