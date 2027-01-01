// 只給 appLinks.mjs 測試用：真的 Electron、真的 preload.cjs 與 src/outsideLinks.mjs、真的 isAppLink、真的滑鼠與鍵盤事件；
// 只有「交給系統」換成記下網址。每一種情形印一行 `STEP {json}`。
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, session } from "electron";
import { isAppLink } from "../../../markdown/dist/urlSchemes.js";
import { guardNavigation, registerLinkBridge, restrictSession } from "../../src/outsideLinks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opened = [];
const shell = { openExternal: async (url) => { opened.push(url); } };
/** 瀏覽器引擎自己要叫起別的 App 時會來問權限（不經過 shell）：記下每一次回了什麼。 */
const engine = [];
const recording = () => ({
  setPermissionCheckHandler: (handler) => session.defaultSession.setPermissionCheckHandler(handler),
  setPermissionRequestHandler: (handler) => session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    handler(contents, permission, (granted) => { if (permission === "openExternal") engine.push(granted); callback(granted); }, details)),
});

const serve = () => new Promise((resolve) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    const control = req.url === "/anchor"
      ? '<a id=b href="t3code://note" style="display:block;width:300px;height:200px">link</a>'
      : '<button id=b style="width:300px;height:200px">press</button>';
    res.end(`<!doctype html><body style="margin:0">${control}`);
  });
  server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
});

app.whenReady().then(async () => {
  restrictSession(recording());
  const origin = await serve();
  const other = await serve();
  const window = new BrowserWindow({ width: 400, height: 400, webPreferences: { contextIsolation: true, sandbox: true, preload: join(here, "../../src/preload.cjs") } });
  registerLinkBridge({ ipcMain, shell, origin, isAppLink });
  guardNavigation(window.webContents, `${origin}/`, shell);
  const contents = window.webContents;
  // 不帶使用者手勢：頁面裡的程式就是程式。
  const run = (code) => contents.executeJavaScript(code);
  const click = () => {
    contents.sendInputEvent({ type: "mouseDown", x: 100, y: 100, button: "left", clickCount: 1 });
    contents.sendInputEvent({ type: "mouseUp", x: 100, y: 100, button: "left", clickCount: 1 });
  };
  const enter = () => {
    contents.focus();
    for (const type of ["keyDown", "char", "keyUp"]) contents.sendInputEvent({ type, keyCode: "\r" });
  };
  // 剛開的視窗還沒畫出頁面以前，送進來的按下、按鍵、滾輪都會被丟掉，只有滑鼠移動照樣送到：
  // 所以用滾輪等（和滑鼠移動一樣不算人按的），頁面收到了才開始按。
  const listening = async () => {
    await run("window.wheels = 0; addEventListener('wheel', () => { wheels += 1; }); 0");
    for (let i = 0; i < 300 && await run("wheels") === 0; i++) {
      contents.sendInputEvent({ type: "mouseWheel", x: 50, y: 50, deltaX: 0, deltaY: 1, canScroll: true });
      await sleep(100);
    }
    if (await run("wheels") === 0) throw new Error("視窗一直收不到滾輪");
  };
  const load = async (url = `${origin}/`) => { await window.loadURL(url); window.show(); await listening(); };
  /** 按鈕的處理換成 `body`，做 `act`，回報交給系統的網址與 `window.answers`。 */
  const scenario = async (name, body, act = click, url) => {
    await load(url);
    opened.length = 0;
    engine.length = 0;
    await run(`window.answers = []; window.say = (p) => p.then((r) => answers.push(r.ok), () => answers.push("rejected")); b.focus(); b.onclick = () => { ${body} }; 0`);
    await run("window.presses = 0; for (const type of ['mousedown', 'keydown']) addEventListener(type, () => { presses += 1; }, true); 0");
    await act();
    await sleep(500);
    // 「不開」的情形也要真的按到了才算數。
    const heard = await run("window.presses");
    if ((act === click || act === enter) && heard !== 1) throw new Error(`${name}：按了一次，頁面收到 ${heard} 次`);
    process.stdout.write(`STEP ${JSON.stringify({ name, opened: [...opened], answers: await run("window.answers"), engineAllowed: engine.includes(true) })}\n`);
  };
  const open = (link) => `say(ondenDesktop.app.openLink(${JSON.stringify(link)}))`;

  await scenario("click", open("t3code://new?prompt=hi"));
  await scenario("keyboard", open("t3code://new?prompt=key"), enter);
  await scenario("twicePerPress", `${open("t3code://one")}; ${open("t3code://two")}`);
  await scenario("forbidden", open("file:///etc/passwd"));
  await scenario("script", open("javascript:alert(1)"));
  await scenario("noPress", "", () => run(open("t3code://auto")));
  await scenario("programClick", open("t3code://fake"), () => run("b.click()"));
  await scenario("afterPress", `setTimeout(() => { ${open("t3code://later")} }, 50)`);
  // 筆記內容裡的連結（就算清理漏掉）：人按了也只是一般導覽。
  await scenario("anchor", "", click, `${origin}/anchor`);
  await scenario("navigate", 'location.assign("t3code://nav")');
  await scenario("windowOpen", 'window.open("t3code://popup")');
  await scenario("iframe", 'const f = document.createElement("iframe"); f.src = "t3code://frame"; document.body.append(f)');
  await scenario("webLink", 'location.assign("https://example.com/")');
  await scenario("otherSite", open("t3code://other-site"), click, `${other}/`);
  await scenario("userContent", open("t3code://user-content"), click, `${origin}/api/files/1`);
  app.exit(0);
}).catch((err) => { process.stderr.write(`${err.stack}\n`); app.exit(1); });
