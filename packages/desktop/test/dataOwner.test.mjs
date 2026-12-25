// 「一份資料只有一個後端」（src/dataOwner.mjs）：另一個行程拿著時的四種情況。不需要 Electron。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { DataFolderInUse, holdDataFolder, socketDir } from "../src/dataOwner.mjs";

const moduleUrl = new URL("../src/dataOwner.mjs", import.meta.url).href;
const dirs = [], children = [];
after(() => {
  children.forEach((c) => c.kill("SIGKILL"));
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const folder = () => { const d = mkdtempSync(join(tmpdir(), "onden-owner-")); dirs.push(d); return d; };

/** 另一個行程拿著 `root`。stops：被請停時就離開。 */
async function holder(root, { stops }) {
  const code = `
    const { holdDataFolder } = await import(${JSON.stringify(moduleUrl)});
    await holdDataFolder(${JSON.stringify(root)}, { onAskedToStop: () => { console.log("asked"); if (${stops}) process.exit(0); } });
    console.log("held");
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  let out = "";
  const exited = new Promise((resolve) => child.once("exit", resolve));
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => { out += d; if (out.includes("held")) resolve(); });
    exited.then(() => reject(new Error(`holder ended early: ${out}`)));
  });
  return { child, exited, output: () => out };
}

describe("holdDataFolder", () => {
  it("拿著的人被請停、等他放掉才拿到", async () => {
    const root = folder();
    const other = await holder(root, { stops: true });
    const release = await holdDataFolder(root);
    assert.equal(await other.exited, 0);
    release();
  });

  it("拿著的人被強制結束：下一個照樣拿得到", async () => {
    const root = folder();
    const other = await holder(root, { stops: false });
    other.child.kill("SIGKILL");
    await other.exited;
    (await holdDataFolder(root, { waitMs: 2000 }))();
  });

  it("拿著的人不停：丟錯，不結束他；經由捷徑指到同一個資料夾也一樣", async () => {
    const root = folder();
    const other = await holder(root, { stops: false });
    const link = join(folder(), "link");
    symlinkSync(root, link, "junction");
    await assert.rejects(holdDataFolder(link, { waitMs: 500 }), DataFolderInUse);
    assert.match(other.output(), /asked/);
    assert.equal(other.child.exitCode, null);
  });

  it("清舊檔清到一半停住、另一個這時來拿：任何時候只有一個拿著", async () => {
    const root = folder();
    const dead = await holder(root, { stops: false });
    dead.child.kill("SIGKILL");
    await dead.exited;
    const contender = (execArgv) => {
      const code = `
        const { holdDataFolder } = await import(${JSON.stringify(moduleUrl)});
        await holdDataFolder(${JSON.stringify(root)}).then(() => console.log("held"), (e) => console.log(e.name));
        setInterval(() => {}, 1000);`;
      const child = spawn(process.execPath, [...execArgv, "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
      children.push(child);
      const state = { child, out: "" };
      child.stdout.on("data", (d) => { state.out += d; });
      return state;
    };
    const slow = contender(["--import", new URL("./fixtures/slowRemove.mjs", import.meta.url).href]);
    while (!slow.out.includes("removing")) await new Promise((r) => setTimeout(r, 20));
    const quick = contender([]);
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal([slow, quick].filter((c) => c.out.includes("held")).length, 1, `slow: ${slow.out} quick: ${quick.out}`);
    slow.child.kill("SIGKILL");
    quick.child.kill("SIGKILL");
  });

  it("通行碼檔寫不進去：丟錯（不是卡住），也不佔著", async () => {
    const root = folder();
    mkdirSync(join(root, "owner-token"));
    await assert.rejects(holdDataFolder(root), { code: "EISDIR" });
    rmSync(join(root, "owner-token"), { recursive: true });
    (await holdDataFolder(root, { waitMs: 1000 }))();
  });

  it("不是 socket 的同名檔（複製資料夾留下的）：不算有人拿著", async () => {
    const root = folder();
    writeFileSync(join(root, "owner-0a1b2c3d.sock"), "junk");
    (await holdDataFolder(root, { waitMs: 1000 }))();
  });

  it("很多個同時搶：一次只有一個拿著，每個最後都拿得到", async () => {
    const root = folder();
    let holding = 0, most = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      const release = await holdDataFolder(root);
      most = Math.max(most, ++holding);
      await new Promise((r) => setTimeout(r, 30));
      holding--;
      release();
    }));
    assert.equal(most, 1);
  });

  it("通行碼不對的請求不理", async () => {
    let asked = false;
    const root = folder();
    const release = await holdDataFolder(root, { onAskedToStop: () => { asked = true; } });
    await new Promise((resolve) => {
      const name = readdirSync(socketDir(root)).find((f) => f.endsWith(".sock"));
      const socket = connect(join(socketDir(root), name), () => socket.end(`${"0".repeat(48)}\n`));
      socket.on("close", resolve);
      socket.resume();
    });
    assert.equal(asked, false);
    release();
  });

  it("資料夾路徑很長也拿得到", async () => {
    const root = join(folder(), "a".repeat(60), "b".repeat(60));
    (await holdDataFolder(root))();
    if (process.platform !== "win32") assert.match(socketDir(root), /^\/tmp\//);
  });
});
