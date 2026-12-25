// 只給 leaving.mjs 測試用：真的 Electron＋真的視窗與 beforeunload，用 src/leaving.mjs；只有原生詢問換成照劇本回答
// （對話框沒辦法自動點）。劇本由 ONDEN_LEAVING_CASE 指定，每一步印一行 `STEP {json}`。
import { app, BrowserWindow } from "electron";
import { createLeaving } from "../../src/leaving.mjs";
import { shellMessages } from "../../src/messages.mjs";

const scenario = process.env.ONDEN_LEAVING_CASE;
const step = (name, detail = {}) => process.stdout.write(`STEP ${JSON.stringify({ name, ...detail })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 下一次詢問回答什麼（0 留下、1 離開）。 */
let answer = 0;
const asked = [];
const dialog = {
  showMessageBoxSync: (...args) => {
    const options = args.at(-1);
    asked.push(options);
    step("asked", { buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId });
    return answer;
  },
};

const leaving = createLeaving({
  app, BrowserWindow, dialog, text: () => shellMessages("en"),
  beforeQuit: () => { step("beforeQuit", { windows: BrowserWindow.getAllWindows().length }); return Promise.resolve(); },
});
app.on("quit", () => step("quit"));

/** @param {boolean} blocking */
async function open(blocking) {
  const window = new BrowserWindow({ show: false });
  const guard = blocking ? "onbeforeunload = (e) => { e.preventDefault(); e.returnValue = ''; };" : "";
  await window.loadURL(`data:text/html,<textarea id=t></textarea><script>${guard}</script>`);
  await window.webContents.executeJavaScript("t.value = 'typed'", true);
  return window;
}
const text = (window) => window.webContents.executeJavaScript("t.value");

app.whenReady().then(async () => {
  const window = await open(scenario !== "free");
  app.on("will-quit", () => step("willQuit"));
  if (scenario === "free") return window.close();

  const attempt = {
    close: () => window.close(),
    quit: () => app.quit(),
    reload: () => window.webContents.reload(),
    then: () => void leaving.leaveThen(async () => { step("next", { windows: BrowserWindow.getAllWindows().length }); app.exit(0); })
      .then((left) => step("settled", { left })),
  }[scenario === "thenLeave" ? "then" : scenario];

  if (scenario === "thenLeave") {
    answer = 1;
    return attempt();
  }

  // 兩次「留下」：視窗與字都在，而且第二次還是問得到（沒有卡在半關的狀態）。
  for (let round = 1; round <= 2; round++) {
    attempt();
    await sleep(500);
    step("stayed", { round, alive: !window.isDestroyed(), text: window.isDestroyed() ? null : await text(window), asked: asked.length });
  }
  if (scenario === "then") {
    // 留下之後作廢：之後一般地關視窗，不能把剛才那件事做掉。
    answer = 1;
    window.close();
    return;
  }
  answer = 1;
  attempt();
  if (scenario === "reload") {
    await sleep(1000);
    step("reloaded", { text: await text(window), asked: asked.length });
    app.exit(0);
  }
});
