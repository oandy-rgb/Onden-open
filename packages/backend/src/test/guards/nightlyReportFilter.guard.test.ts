// The nightly drill's report (docker/peertest/report-filter.sh + report-templates.txt; docs/agents/peer-test-centre.md「每夜演練」) runs on
// production's data and is printed off the VPS: only the scripts' own line templates may pass. Lines shaped like what PostgreSQL,
// pg_restore and node print around a row (a key's values, a COPY context, a quoted value, a stack) and free text must all be left out;
// the lines the drill scripts really print must pass whole.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// (a filter that cannot run — no GNU grep -P — exits non-zero and fails these tests rather than passing nothing silently)
const repo = resolve(import.meta.dirname, "../../../../..");

async function filter(lines: string[]): Promise<string[]> {
  const child = execFile("bash", [resolve(repo, "docker/peertest/report-filter.sh"), repo], { encoding: "utf8" });
  const out = new Promise<string>((done, fail) => {
    let s = "";
    child.stdout!.on("data", (d: string) => { s += d; });
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(s) : fail(new Error(`report-filter.sh exited ${code}`))));
  });
  child.stdin!.end(lines.join("\n") + "\n");
  return (await out).split("\n").filter((l, i, a) => !(l === "" && i === a.length - 1));
}

const U = "0c3906fa-06bf-4600-8a00-269e34cf60ec";
const U2 = "33c5c589-9065-41f8-b3bd-a85016846237";

describe("the nightly report keeps only the drill scripts' own lines", () => {
  it("leaves out row values, contexts, quoted values, stacks, file names and free text", async () => {
    const leaks = [
      "DETAIL:  Key (title)=(home work plan list) already exists.",
      'CONTEXT:  COPY content_nodes, line 5, column title: "home work plan"',
      'pg_restore: error: could not execute query: ERROR:  invalid input syntax for type integer: "0912345678"',
      `DETAIL:  Key (workspace_id, title)=(${U}, 0912345678) already exists.`,
      "Failing row contains (1, home work plan).",
      "QUERY:  SELECT 1",
      "LINE 3: foo",
      "HINT:  something",
      "筆記",
      "plan",
      "0912345678",
      "  detail: 'Key (title)=(我的秘密筆記) already exists.',",
      "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1638:16) {",
      `✗ 1 個被現行筆記引用的媒體檔不在 content.tar：1700000000-家人照片.png（涉及筆記 ${U}）`,
      '- page 8 refused: 23503 insert or update on table "ai_edit_suggestion_items" violates foreign key constraint "x"',
      `    only on the centre: rss_seen / ${U}/https://example.org/blog/post / *`,
      `    only on the centre: ${U} / /新功能 分散式與在線協作`,
      "    only on the centre: block_anchors / 013b99 / home work",
      "- home rows: centre 1, device 1, 1 entries differ",
      `    differs: ${U}: plan_secret`,
      "✓ 筆記",
      "== 筆記",
      "- page 7 refused: home",
      "export: write home:12 has two contents: a snapshot is refused while it is there (snapshot_stamp_conflict)",
      "export: no snapshot (snapshot_stamp_conflict, the plan write(s) above); the import half needs one, so the other problems a join would meet are listed only after these are fixed",
      "△ 2 筆舊編號的寫入標記由這次的 migration 就地修補（同一筆寫入：編號與時鐘沒變），寫入：home:1338",
      `✗ node_id_renewed：1 筆舊編號的寫入標記是還原後寫的（備份沒有這個編號與時鐘），寫入：${U}:plan`,
    ];
    expect(await filter(leaks)).toEqual([]);
  });

  it("keeps the lines the join dry run and the restore drill print", async () => {
    const good = [
      "== 拋棄式資料庫",
      `export: write ${U}:1338 has two contents: a snapshot is refused while it is there (snapshot_stamp_conflict)`,
      "export: no snapshot (snapshot_stamp_conflict, the 1 write(s) above); the import half needs one, so the other problems a join would meet are listed only after these are fixed",
      "✗ 中心這半沒有讀出快照",
      "export: 8 pages, 6305 rows, 8613 stamps",
      "import: 8 pages applied in 12164 ms",
      "import: 40 problems",
      "- page 7 refused: join_stamp_conflict",
      "- page 8 refused: 23503, table ai_edit_suggestion_items, constraint ai_edit_suggestion_items_suggestion_id_fkey",
      "- workspaces rows: centre 1, device 1, 1 entries differ",
      `    differs: ${U}: owner_actor_id`,
      `    only on the centre: node_attributes / ${U}/#0a1b2c3d4e / *`,
      `    only on the centre: node_positions / ${U}/${U2} / position`,
      "    … and 37 more",
      "export: 2 pages of earlier versions, 8 versions, 8 contents, 1 bases",
      "- history page 3 refused: join_history_shape",
      "- earlier versions: centre 8, device 7, 1 entries differ",
      `    only on the centre: ${U}/#aa3387e84a`,
      `    differs: ${U}/#aa3387e84a`,
      "- the earlier versions' finish refused: join_history_digest_mismatch",
      "- the earlier versions' finish accepted them although the checks above did not",
      "",
      "== 1. 驗證備份檔",
      "✓ SHA256SUMS 相符",
      "快照完成：461 個現行節點，28 項計數",
      "✓ 容器 onden-drill-3a588947106e（127.0.0.1:32772，資料庫 o3a588947106e_drill）",
      `✓ 節點編號已換新（還原後、migration 前）：${U} → ${U2}`,
      "✓ bootstrap 讀取成功：25 個欄位，442 個節點",
      "套用的 migration：306_touched_loser_is_no_conflict、308_module_sets_stored_sorted",
      "媒體檔：62 個被引用的檔案都在 content.tar",
      "✗ 筆記數量 3 → 2（應相同）",
      `✗ 1 個被現行筆記引用的媒體檔不在 content.tar：#0a1b2c3d4e（涉及筆記 ${U}）`,
      `節點編號：已換新（${U} → ${U2}），舊編號的寫入標記一筆都沒變`,
      `節點編號：已換新（${U} → ${U2}），舊編號沒有新的寫入`,
      `△ 2 筆舊編號的寫入標記由這次的 migration 就地修補（同一筆寫入：編號與時鐘沒變），寫入：${U}:1338`,
      `✗ node_id_renewed：1 筆舊編號的寫入標記是還原後寫的（備份沒有這個編號與時鐘），寫入：${U}:1339`,
      `✗ node_id_renewed：3 筆舊編號的寫入標記被就地改寫，但沒有套用任何 migration，寫入：${U}:12, ${U2}:7`,
      "通過：還原演練沒有發現問題（備份 backup）",
    ];
    expect(await filter(good)).toEqual(good);
  });
});
