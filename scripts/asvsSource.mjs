#!/usr/bin/env node
// Pin an OWASP ASVS release: write docs/security/asvs-requirements.json (ids, levels, checksum, links) from the
// release's `.flat.json`. Download the file into a new empty folder of its own and pass its path; it is read as data.
//   node scripts/asvsSource.mjs <path>/OWASP_Application_Security_Verification_Standard_5.0.0_en.flat.json --version 5.0.0 --tag v5.0.0_release
// An update shows as a diff of that file; the guard (packages/markdown/src/test/guards/asvs.guard.test.ts) then names
// every new id the map (docs/security/asvs-l2.json) still lacks. Logic: scripts/asvsLib.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pinRelease } from "./asvsLib.mjs";

const [path, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const version = flag("--version");
const tag = flag("--tag");
if (!path || !version || !tag) {
  console.error("用法：node scripts/asvsSource.mjs <發布檔 .flat.json 的路徑> --version 5.0.0 --tag v5.0.0_release");
  process.exit(2);
}
const file = basename(path);
const pinned = pinRelease(readFileSync(path, "utf8"), { version, tag, file, url: `https://github.com/OWASP/ASVS/releases/download/${tag}/${file}` });
const out = join(fileURLToPath(new URL("..", import.meta.url)), "docs/security/asvs-requirements.json");
const head = {
  "//": "由 node scripts/asvsSource.mjs 從 OWASP 的發布檔產生，不要手改（守門比對 requirementsSha256）。只放編號與等級：條文以 CC BY-SA 授權，留在 OWASP，原文看 text.base + text.chapters。",
  standard: "OWASP Application Security Verification Standard",
  licence: "CC BY-SA 4.0 (requirement text not copied)",
};
// One requirement per line, so an update reads as a line diff.
const json = JSON.stringify({ ...head, ...pinned, requirements: [] }, null, 2)
  .replace('"requirements": []', `"requirements": [\n${pinned.requirements.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]`);
writeFileSync(out, `${json}\n`);
console.log(`已寫入 ${out}：ASVS ${version}，${pinned.requirements.length} 項，來源 sha256 ${pinned.source.sha256}`);
