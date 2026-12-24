// What the shadow mode has counted so far, as the text `node dist/admin.js shadow-report` prints. Read only; counts and codes, nothing of any note.
import { sql } from "kysely";
import { db } from "../../dbKysely.js";

type MergeCount = { source: string; outcome: string; n: number; same: number; conflict: number; same_block: number; jia_unpaired: number; yi_unpaired: number };
type CheckCount = { outcome: string | null; n: number };

const CHECKS: Record<string, string> = {
  ok: "套得上，結果和版本全文一致",
  not_exact: "合併列，只確認套得上",
  unfit: "套不上（要查）",
  mismatch: "套完和版本全文不一致（要查）",
  error: "驗的時候出錯（要查）",
};

export async function bodyShadowReport(): Promise<string> {
  const checks = (await sql<CheckCount>`
    SELECT c.outcome, count(*)::int AS n FROM note_body_edits e
      LEFT JOIN body_shadow_edit_checks c ON c.note_id = e.note_id AND c.version_key = e.version_key
     GROUP BY c.outcome`.execute(db)).rows;
  const merges = (await sql<MergeCount>`
    SELECT COALESCE(source, 'unknown') AS source, COALESCE(outcome, 'waiting') AS outcome, count(*)::int AS n,
           count(*) FILTER (WHERE same)::int AS same, count(*) FILTER (WHERE jia_conflict)::int AS conflict,
           count(*) FILTER (WHERE same_block)::int AS same_block, count(*) FILTER (WHERE jia_unpaired)::int AS jia_unpaired,
           count(*) FILTER (WHERE yi_unpaired)::int AS yi_unpaired
      FROM body_shadow_merges GROUP BY 1, 2 ORDER BY 1, 2`.execute(db)).rows;
  const sum = (rows: MergeCount[], field: keyof MergeCount) => rows.reduce((total, row) => total + (row[field] as number), 0);
  const share = (part: number, whole: number) => (whole === 0 ? "—" : `${((part / whole) * 100).toFixed(1)}%`);

  const lines = [`修改紀錄逐列驗（共 ${checks.reduce((t, c) => t + c.n, 0)} 列）`];
  for (const [code, words] of Object.entries(CHECKS)) lines.push(`  ${code} ${words}：${checks.find((c) => c.outcome === code)?.n ?? 0}`);
  lines.push(`  還沒驗（排隊中，或父版本不在這台）：${checks.find((c) => c.outcome === null)?.n ?? 0}`);

  const block = (title: string, rows: MergeCount[]) => {
    const computed = rows.filter((r) => r.outcome === "computed");
    const n = sum(computed, "n");
    lines.push("", `${title}：存檔合併 ${sum(rows, "n")} 次`);
    lines.push(`  算得出 ${n} 次，其中甲乙相同 ${sum(computed, "same")} 次、不同 ${n - sum(computed, "same")} 次`);
    lines.push(`  甲判衝突 ${sum(computed, "conflict")} 次；兩支改到同一段 ${sum(computed, "same_block")} 次`);
    lines.push(`  合併後圍欄或 $$ 不成對：甲 ${sum(computed, "jia_unpaired")} 次、乙 ${sum(computed, "yi_unpaired")} 次`);
    // merged_on_path is printed even at none: its share is what the decision to go on needs
    for (const code of [...new Set([...rows.map((r) => r.outcome), "merged_on_path"])].filter((o) => o !== "computed")) {
      const count = sum(rows.filter((r) => r.outcome === code), "n");
      lines.push(`  ${code}：${count} 次（占 ${share(count, sum(rows, "n"))}）`);
    }
  };
  block("全部", merges);
  for (const source of [...new Set(merges.map((r) => r.source))]) block(`source = ${source}`, merges.filter((r) => r.source === source));
  return lines.join("\n");
}
