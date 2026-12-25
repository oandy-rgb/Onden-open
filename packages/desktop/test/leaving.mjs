// 離開前的詢問（src/leaving.mjs），用真的 Electron：`npm run test:leaving`（要裝好 Electron；沒有螢幕自動用 xvfb-run）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const electron = createRequire(import.meta.url)("electron");
const fixture = fileURLToPath(new URL("./fixtures/leavingApp.mjs", import.meta.url));

function run(scenario) {
  const userData = mkdtempSync(join(tmpdir(), "onden-leaving-test-"));
  const args = [fixture, `--user-data-dir=${userData}`];
  if (process.getuid?.() === 0) args.unshift("--no-sandbox");
  const [command, commandArgs] = process.env.DISPLAY ? [electron, args] : ["xvfb-run", ["-a", electron, ...args]];
  const result = spawnSync(command, commandArgs, { env: { ...process.env, ONDEN_LEAVING_CASE: scenario }, encoding: "utf8", timeout: 30_000 });
  rmSync(userData, { recursive: true, force: true });
  assert.equal(result.status, 0, `${scenario} 沒有正常結束（status ${result.status}）：\n${result.stdout}\n${result.stderr}`);
  return result.stdout.split("\n").filter((l) => l.startsWith("STEP ")).map((l) => JSON.parse(l.slice(5)));
}
const named = (steps, name) => steps.filter((s) => s.name === name);
const stayedTwice = [1, 2].map((round) => ({ name: "stayed", round, alive: true, text: "typed", asked: round }));

describe("離開前詢問", () => {
  it("頁面沒擋：直接關，不問", () => {
    const steps = run("free");
    assert.equal(named(steps, "asked").length, 0);
    assert.equal(named(steps, "quit").length, 1);
  });

  for (const scenario of ["close", "quit"]) {
    it(`頁面擋（${scenario}）：留下＝視窗與字都在、可以再試；離開＝關掉，視窗關了才收尾`, () => {
      const steps = run(scenario);
      assert.deepEqual(named(steps, "stayed"), stayedTwice);
      assert.deepEqual(named(steps, "asked")[0], { name: "asked", buttons: ["Stay", "Leave"], defaultId: 0, cancelId: 0 });
      assert.equal(named(steps, "asked").length, 3);
      assert.deepEqual(named(steps, "beforeQuit"), [{ name: "beforeQuit", windows: 0 }]);
      assert.equal(named(steps, "quit").length, 1);
    });
  }

  it("頁面擋（重新整理）：留下＝原頁與字都在；離開＝重新載入", () => {
    const steps = run("reload");
    assert.deepEqual(named(steps, "stayed"), stayedTwice);
    assert.deepEqual(named(steps, "reloaded"), [{ name: "reloaded", text: "", asked: 3 }]);
    assert.equal(named(steps, "beforeQuit").length, 0);
  });

  it("做完就結束的動作：離開＝視窗關了才做，而且不會先走一般的結束", () => {
    const steps = run("thenLeave");
    assert.equal(named(steps, "asked").length, 1);
    assert.deepEqual(named(steps, "next"), [{ name: "next", windows: 0 }]);
    assert.equal(named(steps, "willQuit").length, 0);
    assert.deepEqual(named(steps, "settled"), [{ name: "settled", left: true }]);
  });

  it("做完就結束的動作（重新開啟、還原）：留下＝不做也不記著；之後一般關視窗不會補做", () => {
    const steps = run("then");
    assert.deepEqual(named(steps, "stayed"), stayedTwice);
    assert.equal(named(steps, "next").length, 0);
    assert.deepEqual(named(steps, "settled"), [1, 2].map(() => ({ name: "settled", left: false })));
    assert.equal(named(steps, "quit").length, 1);
  });
});
