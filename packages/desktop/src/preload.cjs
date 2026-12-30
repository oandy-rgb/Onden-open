// 網頁與桌面外殼之間唯一的橋（desktop/src/aiAnswering/bridge.mjs 的頻道，與 main.mjs 的「重新開啟」）：只有下面這幾個動作，
// 沒有通用的 invoke／send，網頁拿不到 ipcRenderer。sandbox 的 preload 只能用 CommonJS。
const { contextBridge, ipcRenderer } = require("electron");

const CHANNEL = {
  detect: "onden:ai:detect",
  status: "onden:ai:status",
  previewAddress: "onden:ai:preview-address",
  enableOwn: "onden:ai:enable-own",
  disableOwn: "onden:ai:disable-own",
  enableRemote: "onden:ai:enable-remote",
  disableRemote: "onden:ai:disable-remote",
  statusChanged: "onden:ai:status-changed",
};
/** 「重新開啟 Onden」（main.mjs registerAppBridge）：「這台重新加入」寫好標記之後用。 */
const RELAUNCH = "onden:app:relaunch";
/** 打開別的 App 的連結（outsideLinks.mjs）。 */
const OPEN_LINK = "onden:app:open-link";

// 「人按下去的那一次」：真的點擊（滑鼠、觸控、鍵盤按按鈕；程式呼叫的 click() 不算）開一次，用掉或那一輪事件處理完就收回。
// 網頁只能在自己的 click 處理裡同步呼叫 openLink；計時器、等回應之後的自動跳轉都拿不到。
let pressed = false;
window.addEventListener("click", (event) => {
  if (!event.isTrusted) return;
  pressed = true;
  setTimeout(() => { pressed = false; });
}, true);

contextBridge.exposeInMainWorld("ondenDesktop", {
  version: 1,
  app: {
    relaunch: () => ipcRenderer.invoke(RELAUNCH),
    openLink: (/** @type {string} */ url) => {
      const byPerson = pressed;
      pressed = false;
      return byPerson ? ipcRenderer.invoke(OPEN_LINK, url) : Promise.resolve({ ok: false });
    },
  },
  ai: {
    detect: () => ipcRenderer.invoke(CHANNEL.detect),
    status: () => ipcRenderer.invoke(CHANNEL.status),
    previewAddress: (text) => ipcRenderer.invoke(CHANNEL.previewAddress, text),
    enableOwn: (input) => ipcRenderer.invoke(CHANNEL.enableOwn, input),
    disableOwn: () => ipcRenderer.invoke(CHANNEL.disableOwn),
    enableRemote: (input) => ipcRenderer.invoke(CHANNEL.enableRemote, input),
    disableRemote: () => ipcRenderer.invoke(CHANNEL.disableRemote),
    /** 狀態變了就呼叫 callback；回傳取消訂閱的函式。 */
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on(CHANNEL.statusChanged, listener);
      return () => ipcRenderer.removeListener(CHANNEL.statusChanged, listener);
    },
  },
});
