// 電腦版自己寫的檔案：斷電之後要嘛是舊的完整內容、要嘛是新的。順序＝寫暫存檔 → 刷檔 → 改名 → 刷資料夾。
import assert from "node:assert/strict";
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createAiAnsweringStore } from "../src/aiAnswering/store.mjs";
import { dataLayout, loadOrCreateSecrets, writeSettings } from "../src/dataLayout.mjs";

/** 記下跑 run 期間的刷檔與改名（資料夾本身記成 "."）。 */
function diskSteps(t, dir, run) {
  const steps = [];
  const paths = new Map();
  const name = (path) => (path === dir ? "." : basename(path).replace(/\.\d+\.tmp$/, ".tmp"));
  const { openSync, fsyncSync, renameSync } = fs;
  t.mock.method(fs, "openSync", (path, ...rest) => { const fd = openSync(path, ...rest); paths.set(fd, String(path)); return fd; });
  t.mock.method(fs, "fsyncSync", (fd) => { steps.push(`flush ${name(paths.get(fd))}`); fsyncSync(fd); });
  t.mock.method(fs, "renameSync", (from, to) => { steps.push(`rename ${name(String(to))}`); renameSync(from, to); });
  syncBuiltinESMExports();
  try { run(); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  return steps;
}

const durable = (file) => [`flush ${file}.tmp`, `rename ${file}`, "flush ."];
const cipher = { available: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() };
const writers = [
  ["secrets.json", (dir) => loadOrCreateSecrets(dataLayout(dir))],
  ["desktop.json", (dir) => writeSettings(dataLayout(dir), { webPort: 4000 })],
  ["ai-answering.json", (dir) => createAiAnsweringStore({ file: join(dir, "ai-answering.json"), cipher }).saveEnabled("own", { code: "c" })],
];

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "onden-durable-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const [file, write] of writers) {
  test(`${file}：改名前刷檔、改名後刷資料夾`, { skip: process.platform === "win32" }, (t) => {
    const dir = scratch(t);
    assert.deepEqual(diskSteps(t, dir, () => write(dir)), durable(file));
    assert.deepEqual(readdirSync(dir), [file]);
  });

  test(`${file}：上次被砍留下的寬權限暫存檔不會把權限帶過來`, { skip: process.platform === "win32" }, (t) => {
    const dir = scratch(t);
    writeFileSync(join(dir, `${file}.${process.pid}.tmp`), "leftover", { mode: 0o644 });
    write(dir);
    assert.equal(statSync(join(dir, file)).mode & 0o077, 0);
    assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /leftover/);
  });
}

// 守門：會寫檔案內容的 fs 函式只有 durableWrite.mjs 能用。
// dataOwner.mjs 的擁有者憑證只在後端活著時有意義，斷電後本來就作廢，不需要刷到磁碟。
// ratchet:list desktop-raw-file-writes
const RAW_WRITE_ALLOWED = ["durableWrite.mjs", "dataOwner.mjs"];

test("電腦版的檔案內容只經過 durableWrite.mjs 寫出", () => {
  const src = new URL("../src/", import.meta.url);
  const offenders = readdirSync(src, { recursive: true })
    .map(String)
    .filter((file) => /\.(mjs|cjs)$/.test(file) && !RAW_WRITE_ALLOWED.includes(file))
    .filter((file) => /\b(writeFile|writeFileSync|writeSync|appendFile|appendFileSync|createWriteStream)\b/.test(readFileSync(new URL(file, src), "utf8")));
  assert.deepEqual(offenders, [], "改用 durableWrite.mjs 的 writeFileDurable");
});
