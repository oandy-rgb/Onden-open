// 故意寫壞的產品引擎：證明這個比對抓得到錯。每個壞法是產品原始碼裡換掉一行，寫到 gen/ 再載入（不改產品的檔）。
// 產品那一行改了、換不到，就丟例外：照新的寫法更新這裡。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { replayEngine, type Engine } from "./engines.js";

const here = dirname(fileURLToPath(import.meta.url));
const product = join(here, "../../../../../../packages/backend/src");
const folder = join(product, "services/bodyReplay");
const merge = join(here, "../../../../../../packages/markdown/src/replay");

export const BREAKS = [
  { slug: "order", what: "先後規則：同一點兩邊插入，大的在左", file: "replay/walker.ts", from: "this.stepOf(b)]!.identity) || a - b) < 0;", to: "this.stepOf(b)]!.identity) || a - b) > 0;" },
  { slug: "right-origin", what: "右原點：用 Fugue 版（只有左原點相同才記）", file: "replay/walker.ts", from: "const originRight = sequence.firstKnownFrom(cursor)?.lv ?? NONE;", to: "const known = sequence.firstKnownFrom(cursor); const originRight = known && known.originLeft === originLeft ? known.lv : NONE;" },
  { slug: "delete-twice", what: "重複刪除：別人已刪掉的字不算，往後多刪一個", file: "replay/sequence.ts", from: "(run) => run.state === 0);", to: "(run) => run.state === 0 && !run.deleted);" },
  { slug: "positions", what: "位置換算：同一次存檔的後面幾處忘了扣掉刪掉的長度", file: "replay/walker.ts", from: "offset += ins.length - del;", to: "offset += ins.length;" },
  { slug: "parents", what: "父版本：合併過的版本只認第一個父版本", file: "index.ts", from: "steps.push({ identity: node.identity, parents, ops: node.edit.ops });", to: "steps.push({ identity: node.identity, parents: parents.slice(0, 1), ops: node.edit.ops });" },
  { slug: "subtree", what: "並行插入：不跳過別人那一串底下的字", file: "replay/walker.ts", from: "skippingSubtree = theirRight < 0;", to: "skippingSubtree = false;" },
] as const;

/** The replay (backend) and the merge it calls (shared package), copied side by side. */
const sources = () => {
  const ts = (dir: string) => readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
  return [...ts(folder), ...ts(merge).map((n) => `replay/${n}`)];
};

export async function brokenEngine({ slug, what, file, from, to }: (typeof BREAKS)[number]): Promise<Engine> {
  const out = join(here, "gen", `break-${slug}`);
  mkdirSync(join(out, "replay"), { recursive: true });
  for (const name of sources()) {
    let source = readFileSync(name.startsWith("replay/") ? join(merge, name.slice("replay/".length)) : join(folder, name), "utf8");
    if (name === file) {
      if (source.split(from).length !== 2) throw new Error(`breaks.ts「${slug}」：${file} 裡要剛好有一處「${from}」。產品那一行改了就照新的寫法更新這裡。`);
      source = source.replace(from, to);
    }
    source = source.replaceAll('"../../spine/', `"${relative(out, join(product, "spine"))}/`);
    source = source.replaceAll('"@onden/markdown/replay"', '"./replay/index.ts"');
    writeFileSync(join(out, name), `// 自動產生（breaks.ts），不要手改、不進版本庫。\n${source}`);
  }
  const made = (await import(join(out, "index.ts"))) as typeof import("../../../../../../packages/backend/src/services/bodyReplay/index.js");
  return replayEngine(what, made.replayMerge);
}
