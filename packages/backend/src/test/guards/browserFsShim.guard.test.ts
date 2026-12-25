// 後端 src 從 node:fs 與 node:fs/promises 具名匯入的每個名稱，瀏覽器版的替身（browser-shims/fs.mjs、fsPromises.mjs）都要有，
// 否則 `npm run build:browser` 才在合併列車上失敗（peerRejoin 的 closeSync／fsyncSync／writeSync、mediaFiles 的 link 就是這樣漏的）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error — 純 .mjs 替身
import * as fs from "../../../browser-shims/fs.mjs";
// @ts-expect-error — 純 .mjs 替身
import * as fsPromises from "../../../browser-shims/fsPromises.mjs";

const SRC = join(__dirname, "../..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("browser node:fs shim", () => {
  it.each<[string, object]>([["node:fs", fs], ["node:fs/promises", fsPromises]])("has every name the backend imports from %s", (module, shim) => {
    const missing: string[] = [];
    for (const file of sources(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/import\s+\{([^}]*)\}\s+from\s+"([^"]+)";/g)) {
        if (m[2] !== module) continue;
        for (const part of m[1]!.split(",")) {
          if (/^\s*type\s/.test(part)) continue; // a type leaves nothing to import
          const name = part.trim().split(/\s+as\s+/)[0]!;
          if (name && !(name in shim)) missing.push(`${file.slice(SRC.length + 1)}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
