// 什麼能離開 App 的視窗、交給系統打開。三條路，各有各的門：
//   網頁自己導覽或開新視窗（不分是誰發起的）＝只有 http、https、mailto；
//   別的 App 的連結（`t3code://…`）＝只走 preload 的 `app.openLink`：App 自己的畫面、人按下去的那一次（preload.cjs 判斷）；
//   瀏覽器引擎自己想叫起別的 App（內嵌頁面、轉址）＝權限一律拒絕。
import { isOwnPage } from "./aiAnswering/bridge.mjs";

/** preload.cjs 的同一個名字。 */
export const OPEN_LINK_CHANNEL = "onden:app:open-link";

/** Electron 預設放行所有權限（相機、麥克風、定位、叫起別的 App…）；只放行 App 現有功能要用的。 @param {import("electron").Session} session */
export function restrictSession(session) {
  const allowed = new Set(["clipboard-sanitized-write", "clipboard-read", "notifications", "fullscreen"]);
  session.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed.has(permission)));
  session.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

/** 視窗只該待在自己的網址；網頁連結交給系統瀏覽器。 @param {import("electron").WebContents} contents @param {string} appUrl @param {Pick<import("electron").Shell, "openExternal">} shell */
export function guardNavigation(contents, appUrl, shell) {
  const origin = new URL(appUrl).origin;
  const openOutside = (/** @type {string} */ target) => {
    try {
      const parsed = new URL(target);
      if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") void shell.openExternal(target);
    } catch { /* 不是網址就不開 */ }
  };
  contents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === origin) return { action: "allow" };
    openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    openOutside(url);
  });
}

/**
 * `app.openLink` 的主程序端：只回應 App 自己的畫面，只打開 `isAppLink` 認可的連結。回 `{ ok: false }`＝沒有打開。
 * @param {{ ipcMain: Pick<import("electron").IpcMain, "handle" | "removeHandler">, shell: Pick<import("electron").Shell, "openExternal">,
 *   origin: string, isAppLink: (url: string) => boolean }} options
 */
export function registerLinkBridge({ ipcMain, shell, origin, isAppLink }) {
  ipcMain.removeHandler(OPEN_LINK_CHANNEL);
  ipcMain.handle(OPEN_LINK_CHANNEL, async (event, url) => {
    if (!isOwnPage(event, origin)) throw new Error("bridge: untrusted sender");
    if (typeof url !== "string" || !isAppLink(url)) return { ok: false };
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch { return { ok: false }; } // 沒有程式收這種連結
  });
}
