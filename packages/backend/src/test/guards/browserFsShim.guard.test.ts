// 後端 src 從 node:fs 具名匯入的每個名稱，瀏覽器版的替身（browser-shims/fs.mjs）都要有，
// 否則 `npm run build:browser` 才在合併列車上失敗（peerRejoin 的 closeSync／fsyncSync／writeSync 就是這樣漏的）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error — 純 .mjs 替身
import * as shim from "../../../browser-shims/fs.mjs";

const SRC = join(__dirname, "../..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("browser node:fs shim", () => {
  it("has every name the backend imports from node:fs", () => {
    const missing: string[] = [];
    for (const file of sources(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"node:fs";/g)) {
        for (const part of m[1]!.split(",")) {
          const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!;
          if (name && !(name in shim)) missing.push(`${file.slice(SRC.length + 1)}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
