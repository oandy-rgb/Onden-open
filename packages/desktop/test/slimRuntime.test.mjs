// 打包前後：語意搜尋的執行環境只留要打包的那個平台（scripts/slimRuntime.mjs）。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertLicenceTexts, keepOnlyThisPlatform } from "../scripts/slimRuntime.mjs";

function fake() {
  const nm = mkdtempSync(join(tmpdir(), "onden-slim-"));
  for (const where of ["darwin/arm64", "linux/arm64", "linux/x64", "win32/x64"]) {
    mkdirSync(join(nm, "onnxruntime-node/bin/napi-v6", where), { recursive: true });
    writeFileSync(join(nm, "onnxruntime-node/bin/napi-v6", where, "binding.node"), where);
  }
  mkdirSync(join(nm, "onnxruntime-web/dist"), { recursive: true });
  return nm;
}

test("只留要打包平台的執行檔，不帶瀏覽器版", (t) => {
  const nm = fake();
  t.after(() => rmSync(nm, { recursive: true, force: true }));
  keepOnlyThisPlatform(nm, "linux", "x64");
  assert.equal(readFileSync(join(nm, "onnxruntime-node/bin/napi-v6/linux/x64/binding.node"), "utf8"), "linux/x64");
  for (const gone of ["darwin/arm64", "linux/arm64", "win32/x64"]) assert.ok(!existsSync(join(nm, "onnxruntime-node/bin/napi-v6", gone)), gone);
  assert.ok(!existsSync(join(nm, "onnxruntime-web")));
});

test("沒有那個平台就打包失敗，不打出一個跑不起來的", (t) => {
  const nm = fake();
  t.after(() => rmSync(nm, { recursive: true, force: true }));
  assert.throws(() => keepOnlyThisPlatform(nm, "freebsd", "x64"), /沒有 freebsd-x64/);
});

test("stage.mjs 真的用它", () => {
  assert.match(readFileSync(new URL("../scripts/stage.mjs", import.meta.url), "utf8"), /keepOnlyThisPlatform\(join\(server, "node_modules"\), process\.platform, process\.arch\)/);
});

test("另外裝的套件沒有授權條款就打包失敗", (t) => {
  const server = mkdtempSync(join(tmpdir(), "onden-licence-"));
  t.after(() => rmSync(server, { recursive: true, force: true }));
  const pkg = (path, ...files) => {
    mkdirSync(join(server, path), { recursive: true });
    for (const file of ["package.json", ...files]) writeFileSync(join(server, path, file), "{}");
  };
  const notices = join(server, "notices");
  mkdirSync(notices);
  pkg("node_modules/locked");
  pkg("node_modules/@huggingface/transformers", "LICENSE");
  pkg("node_modules/onnxruntime-node");
  const check = () => assertLicenceTexts(server, { "node_modules/locked": {} }, notices);
  assert.throws(check, /onnxruntime-node/);
  writeFileSync(join(notices, "onnxruntime-LICENSE.txt"), "MIT");
  check();
  pkg("node_modules/@huggingface/transformers/node_modules/bare");
  assert.throws(check, /bare/);
});

test("打包時真的查", () => {
  assert.match(readFileSync(new URL("../scripts/stage.mjs", import.meta.url), "utf8"), /^assertLicenceTexts\(server, /m);
});
