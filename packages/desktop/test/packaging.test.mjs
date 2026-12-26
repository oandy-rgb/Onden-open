// 打包設定：AppImage 是一個壓縮檔系統，每次打開都邊讀邊解壓（後端的上萬個檔、Electron、Node）。
// xz 解壓慢到打開要兩分鐘；量法見 test/startupTimes.mjs。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { build } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("AppImage 用 gzip 壓縮（不讓 electron-builder 選 xz）", () => {
  assert.equal(build.appImage?.compression, "gzip");
});
