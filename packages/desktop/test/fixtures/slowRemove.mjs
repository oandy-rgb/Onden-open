// 只給 dataOwner.test.mjs 用：以 `node --import` 載入，讓「刪掉 socket 檔」之前停一下，把「看到沒人聽」和「刪」之間的空隙撐開。
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const rmSync = fs.rmSync;
let slowed = false;
fs.rmSync = (path, options) => {
  if (!slowed && String(path).endsWith(".sock")) {
    slowed = true;
    console.log("removing");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  }
  return rmSync(path, options);
};
syncBuiltinESMExports();
