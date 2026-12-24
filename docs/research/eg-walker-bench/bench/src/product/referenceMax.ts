// 參考實作改成 FugueMax 右原點版：讀收錄的原始碼、只換它自己註解裡標明的那一行，寫到 gen/ 載入（不改收錄的檔）。
// 定案的規則是 FugueMax（docs/decisions/body-insert-order.md），所以逐字要相同的是這一版；原樣的 Fugue 版另外數差幾組。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const vendor = join(here, "..", "vendor", "eg-walker-reference");
let src = readFileSync(join(vendor, "index.ts"), "utf8");
const swap = (from: string, to: string) => {
  if (!src.includes(from)) throw new Error(`收錄的參考實作這一行變了：${from}`);
  src = src.replace(from, to);
};
swap("rightParent = (nextItem.originLeft === originLeft) ? nextItem.opId : -1", "rightParent = nextItem.opId");
src = src.replace(/(["'])\.\/causal-graph\.js\1/g, '"../../vendor/eg-walker-reference/causal-graph.js"');
mkdirSync(join(here, "gen"), { recursive: true });
writeFileSync(join(here, "gen", "reference.ts"), `// 自動產生（referenceMax.ts），不要手改、不進版本庫。\n${src}`);

const made = (await import("./gen/reference.js")) as typeof import("../vendor/eg-walker-reference/index.js");
export const checkoutFugueMax = made.checkoutSimpleString;
