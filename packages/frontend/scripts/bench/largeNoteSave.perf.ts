// What one autosave of a very large note costs on the device (issue #2392): a note the shape of a long bookmark
// list (about 600,000 characters, 6,000 links), one character typed in the middle. The steps are the app's own
// code, in the order a save runs them (lib/data/draftActions.ts → noteWriter.change → writeLifecycle):
//   1. the request the writer builds: the whole body and its merge base (noteWriter.change)
//   2. the queue's record of it before it is sent, online too (writeQueue.recordWrite → localDbWorker.addPendingWrite)
//   3. the local copy of the note (writeLifecycle mirror → localDbWorker.upsertNode → localMirror.upsertNodeInto)
//   4. what goes over the wire: the patch (writeQueue → patchedBody)
// Measured in Node on a real sql.js database, so IndexedDB (the journal record of step 2, the coalesced whole-database
// save after step 3) and the copy to the worker are measured only by size, not time.
//
// It only measures and prints (`npm run bench` runs it with the frontend part); the budgets come with the change that
// acts on these numbers.
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { timeMs } from "../../../../scripts/bench/stats.mjs";
import type { ContentNode } from "../../src/lib/api";
import { patchedBody } from "../../src/lib/data/patchedBody";
import { prepareLocalDatabase } from "../../src/lib/localDbSchema";
import { upsertNodeInto } from "../../src/lib/localMirror";
import { writeTargets } from "../../src/lib/pendingWriteTargets";

const RUNS = Number(process.env.BENCH_RUNS ?? 9);
const kb = (bytes: number) => Math.round(bytes / 102.4) / 10;
const utf8 = (s: string) => new TextEncoder().encode(s).length;

/** A bookmark list of about `targetChars` characters and twice as many lines as links (the owner's note: 591,781
 *  characters, 13,205 lines, 6,335 links): sections of link lines, a note line under each. Deterministic. */
function largeBookmarkList(links: number, targetChars: number): string {
  const out: string[] = [];
  let chars = 0;
  for (let i = 0; i < links; i++) {
    if (i % 50 === 0) out.push("", `## 第 ${i / 50 + 1} 組書籤`, "");
    const link = `- [書籤 ${i}:資料結構與系統設計](https://example.com/a/${i}/slug-${i})`;
    const note = `  重點:第 ${i} 筆,記下為什麼收藏、讀到哪裡。`;
    out.push(link, note);
    chars += link.length + note.length + 2;
  }
  for (let i = 0; chars < targetChars; i++) {
    const more = `  補充 ${i}:${"這是一段補足長度的說明文字。".repeat(4)}`;
    out.push(more);
    chars += more.length + 1;
  }
  return out.join("\n");
}

describe("large note autosave on the device", () => {
  it("measures the request, the queue record, the local copy and the patch", async () => {
    const base = largeBookmarkList(6_000, 600_000);
    const middle = Math.floor(base.length / 2);
    const next = base.slice(0, middle) + "字" + base.slice(middle);
    const id = "00000000-0000-4000-8000-000000000001";
    const path = `/api/nodes/${id}`;
    const report: Record<string, unknown> = { chars: base.length, lines: base.split("\n").length, bodyKB: kb(utf8(base)) };
    const timed = async (name: string, fn: () => void) => { report[name] = (await timeMs(fn, { runs: RUNS })).median; };

    // 1. The request noteWriter.change builds.
    let request = "";
    await timed("buildRequestMs", () => { request = JSON.stringify({ markdown: next, base_markdown: base }); });
    report.requestKB = kb(utf8(request));
    await timed("structuredCloneRequestMs", () => { structuredClone({ method: "PATCH", path, body: request }); });

    // 2. The queue's record: which entities it touches (parses the request), then the row.
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    prepareLocalDatabase(db);
    await timed("queueTargetsMs", () => { writeTargets({ method: "PATCH", path, body: request }); });
    await timed("queueRowInsertAndDeleteMs", () => {
      db.run("INSERT INTO pending_writes (method, path, body, idem_key, targets, made_at) VALUES (?, ?, ?, ?, ?, ?)", ["PATCH", path, request, "k", "[]", 0]);
      db.run("DELETE FROM pending_writes WHERE idem_key = 'k'");
    });

    // 3. The local copy: the row and its full-text entry.
    const node = { id, title: "書籤清單", markdown: base, node_type: "content", source_type: "manual", parent_id: null, hidden: false, slug: "list", updated_at: "2026-12-05T00:00:00Z" } as unknown as ContentNode;
    upsertNodeInto(db, node, { from: "server" });
    let flip = false;
    await timed("localCopyUpsertMs", () => { flip = !flip; upsertNodeInto(db, { ...node, markdown: flip ? next : base }, { from: "local" }); });
    const fts = (() => { try { return db.exec("SELECT count(*) FROM nodes_fts")[0]?.values[0]?.[0] === 1; } catch { return false; } })();
    report.localFullTextIndexed = fts;
    let exported: Uint8Array = new Uint8Array();
    await timed("wholeDatabaseExportMs (this note only)", () => { exported = db.export(); });
    report.wholeDatabaseExportKB = kb(exported.length);

    // 4. The wire.
    let sent: string | null = null;
    await timed("patchedBodyMs", () => { sent = patchedBody("PATCH", path, request); });
    expect(sent).not.toBeNull();
    report.sentBytes = utf8(sent!);

    console.log(`[large-note device] ${JSON.stringify(report, null, 2)}`);
    db.close();
  });
});
