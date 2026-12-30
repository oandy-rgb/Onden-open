// 什麼能交給系統打開（src/outsideLinks.mjs、preload.cjs 的 `app.openLink`），用真的 Electron：`npm run test:applinks`
// （要裝好 Electron、根目錄建過 @onden/markdown；沒有螢幕自動用 xvfb-run）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, it } from "node:test";

const electron = createRequire(import.meta.url)("electron");
const fixture = fileURLToPath(new URL("./fixtures/appLinksApp.mjs", import.meta.url));

describe("別的 App 的連結", () => {
  const steps = new Map();
  before(() => {
    const userData = mkdtempSync(join(tmpdir(), "onden-applinks-test-"));
    const args = [fixture, `--user-data-dir=${userData}`];
    if (process.getuid?.() === 0) args.unshift("--no-sandbox");
    const [command, commandArgs] = process.env.DISPLAY ? [electron, args] : ["xvfb-run", ["-a", electron, ...args]];
    const result = spawnSync(command, commandArgs, { encoding: "utf8", timeout: 90_000 });
    rmSync(userData, { recursive: true, force: true });
    assert.equal(result.status, 0, `沒有正常結束（status ${result.status}）：\n${result.stdout}\n${result.stderr}`);
    for (const line of result.stdout.split("\n").filter((l) => l.startsWith("STEP "))) {
      const { name, ...step } = JSON.parse(line.slice(5));
      steps.set(name, step);
    }
  });
  const expect = (name, opened, answers) => assert.deepEqual(steps.get(name), { opened, answers, engineAllowed: false });

  it("滑鼠按下：交給系統", () => expect("click", ["t3code://new?prompt=hi"], [true]));
  it("鍵盤按按鈕：交給系統", () => expect("keyboard", ["t3code://new?prompt=key"], [true]));
  it("一次按壓只開一個", () => {
    assert.deepEqual(steps.get("twicePerPress").opened, ["t3code://one"]);
    assert.deepEqual([...steps.get("twicePerPress").answers].sort(), [false, true]);
  });
  it("isAppLink 不收的：就算人按的也不開", () => { expect("forbidden", [], [false]); expect("script", [], [false]); });
  it("沒有人按：不開", () => expect("noPress", [], [false]));
  it("程式呼叫 click()：不開", () => expect("programClick", [], [false]));
  it("按完之後才跳的：不開", () => expect("afterPress", [], [false]));
  it("頁面裡指向 App 的一般連結，按了也不開", () => expect("anchor", [], []));
  it("頁面自己導覽、開新視窗、內嵌框架指向 App 連結：不開", () => {
    expect("navigate", [], []);
    expect("windowOpen", [], []);
    expect("iframe", [], []);
  });
  it("網頁連結照舊交給系統瀏覽器", () => expect("webLink", ["https://example.com/"], []));
  it("不是 App 自己的畫面（別的來源、/api/ 底下的使用者內容）：拒絕", () => {
    expect("otherSite", [], ["rejected"]);
    expect("userContent", [], ["rejected"]);
  });
});
