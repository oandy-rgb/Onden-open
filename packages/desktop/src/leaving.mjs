// App 怎麼離開：關視窗、結束、重新整理、重新開啟、還原，都先讓頁面有機會擋下。
// Electron 不像瀏覽器會自己問：頁面擋下 beforeunload 時它只是默默取消，所以由這裡問「留下／離開」。
// 「有沒有東西還沒留住」由頁面決定（要不要擋），這裡只負責問，不再判斷一次。
//
// 兩個不變條件：
// - 後端要等視窗真的關掉才停（will-quit，不是 before-quit）：按「留下」之後，頁面照常能存。
//   問的當下不能：同步的對話框停住主程序，/api 的轉送也停著，回答之後才送得出去。
// - app.exit() 不會問頁面，所以要「做完一件事就結束」的動作用 leaveThen，不直接呼叫它。

/**
 * @param {object} deps
 * @param {import("electron").App} deps.app
 * @param {typeof import("electron").BrowserWindow} deps.BrowserWindow
 * @param {Pick<import("electron").Dialog, "showMessageBoxSync">} deps.dialog
 * @param {() => { leaveTitle: string, leaveDetail: string, stay: string, leave: string }} deps.text
 * @param {() => Promise<void> | null} deps.beforeQuit 視窗都關了、App 要結束前的收尾；null＝已經有人在收尾，直接結束。
 */
export function createLeaving({ app, BrowserWindow, dialog, text, beforeQuit }) {
  /** 視窗都關掉後要做的事；頁面擋下而使用者選「留下」就作廢。 @type {{ next: () => Promise<void>, settle: (left: boolean) => void } | null} */
  let afterClose = null;
  const takeAfterClose = () => {
    const pending = afterClose;
    afterClose = null;
    return pending;
  };

  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-prevent-unload", (event) => {
      const t = text();
      /** @type {import("electron").MessageBoxSyncOptions} */
      const options = { type: "question", message: t.leaveTitle, detail: t.leaveDetail, buttons: [t.stay, t.leave], defaultId: 0, cancelId: 0, noLink: true };
      const parent = BrowserWindow.fromWebContents(contents);
      // 要同步問：preventDefault（＝放行）只在這個事件處理中有效。
      const answer = parent ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options);
      if (answer === 1) event.preventDefault();
      else takeAfterClose()?.settle(false);
    });
  });

  app.on("window-all-closed", () => {
    const pending = takeAfterClose();
    if (!pending) return app.quit();
    pending.settle(true);
    void pending.next();
  });

  app.on("will-quit", (event) => {
    const done = beforeQuit();
    if (!done) return;
    event.preventDefault();
    void done.finally(() => app.exit(0));
  });

  return {
    /** 關掉所有視窗，都關成了才執行 `next`（由它決定怎麼結束 App）。回傳 false＝使用者選了「留下」，`next` 不會執行。
     *  @param {() => Promise<void>} next @returns {Promise<boolean>} */
    leaveThen(next) {
      const open = BrowserWindow.getAllWindows();
      if (open.length === 0) {
        void next();
        return Promise.resolve(true);
      }
      takeAfterClose()?.settle(false);
      return new Promise((settle) => {
        afterClose = { next, settle };
        for (const window of open) window.close();
      });
    },
  };
}
