// A desktop notification, best effort: the answerer runs unattended, so the one thing worth interrupting a person for is
// "your AI's key was refused". A missing tool, an unsupported system or a failing command is silent: it must never stop the loop.
import { execFile } from "node:child_process";

/** @param {string} text AppleScript string literal */
const appleQuote = (text) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * @param {{ title: string, body: string }} message
 * @param {{ platform?: NodeJS.Platform, run?: (file: string, args: string[]) => Promise<unknown> }} [io]
 */
export async function desktopNotify({ title, body }, { platform = process.platform, run = execFileQuiet } = {}) {
  try {
    if (platform === "linux") await run("notify-send", ["--app-name=Onden", title, body]);
    else if (platform === "darwin") await run("osascript", ["-e", `display notification ${appleQuote(body)} with title ${appleQuote(title)}`]);
    // Windows: no toast without a helper program; the log line and `status` still say it.
  } catch { /* no notification tool: nothing to do */ }
}

/** @param {string} file @param {string[]} args */
const execFileQuiet = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 5000 }, (error) => (error ? reject(error) : resolve(undefined)));
});

export const REFUSED_NOTICE = {
  title: "Onden：這台電腦的 AI 鑰匙被拒絕了",
  body: "伺服器不再接受這台電腦的 AI 連線碼（可能已撤銷或換過），所以現在沒有人回答問題。到 Onden 的「設定 › AI」取得新的連線碼，再執行 onden-ai-answerer rekey。",
};
