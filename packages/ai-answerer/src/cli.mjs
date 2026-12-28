// onden-ai-answerer run | login | install | rekey | uninstall | status | external <next|tools|call|finish|fail>
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { ADAPTER_IDS, createAdapters, detectAdapter, inferAdapterId } from "./adapters/index.mjs";
import { parseServerAddress } from "./address.mjs";
import { runExternal } from "./external.mjs";
import { readConnectionCode, writeConnectionCode } from "./keyFile.mjs";
import { desktopNotify, REFUSED_NOTICE } from "./notify.mjs";
import { createStateRecorder, readState, STATE_WORDS, stateFilePath } from "./stateFile.mjs";
import { managedReport, runLoop } from "./loop.mjs";
import { createClient } from "./protocol.mjs";
import { connectionSource, signIn } from "./signIn.mjs";
import * as service from "./service.mjs";

const HELP = `用法：onden-ai-answerer <指令> [選項]

指令
  run         在前景執行：從 Onden 領問題，交給這台電腦上已登入的 AI 工具回答（預設）
  login       用登入取代貼連線碼：印出一個網址和代碼，你在 Onden 按同意後寫進 --key-file
  install     安裝成使用者層級的背景服務（Linux／systemd，含記憶體上限）
  uninstall   移除背景服務
  rekey       換上新的連線碼（從標準輸入讀，不重新安裝）；背景服務會自動重啟
  status      看背景服務與回答程式現在的狀態（含連線碼被拒絕、從何時起）
  external    外部模式：給這個程式「啟動不了、也看管不到」的 AI（例如在別家伺服器上、照自己排程跑的 AI 服務）一步一步地回答

外部模式（不受看管）
  external next              等一下有沒有問題（最多 25 秒），領第一個領得到的，印出問題、編號與回答期限（JSON）；沒有就印 {"id":null}；問題附了圖就多一個 image（圖片檔的位置，這題結束就刪掉）
  external tools             這個問題能用的 Onden 工具
  external call <工具> '<JSON 參數>'   用這個問題的權限呼叫一個 Onden 工具
  external finish            從標準輸入讀 Markdown 答案交回；空的就回報失敗
  external fail              放棄這個問題，回報失敗
  注意：外部模式不受看管。管理模式（run）由這個程式自己啟動 AI 工具、只給它 Onden 的工具；
  外部模式的 AI 在別處執行，Onden 管不到它的其他能力，問題與相關筆記會送到那個服務。
  這個問題專用的金鑰只存在一個權限 600 的狀態檔，不會出現在輸出、命令列或環境變數；超過回答期限的呼叫會被拒絕並回報失敗。
  伺服器與狀態檔由擁有者在安裝時用環境變數設定（ONDEN_SERVER_URL；ONDEN_AI_STATE_FILE，預設 ~/.config/onden/external-answerer.json），
  外部模式不接受 --server、--state-file；狀態檔只對第一次用的伺服器工作。

選項
  --server <網址>        Onden 伺服器網址（或環境變數 ONDEN_SERVER_URL）
  --key-file <路徑>      存放這個 AI 連線碼（或 login 寫的登入資料）的檔案（或 ONDEN_AI_KEY_FILE）；權限必須是 600
  --tool <名稱>          指定 AI 工具（${ADAPTER_IDS.join(" / ")}；預設自動偵測；或 ONDEN_AI_TOOL）
  --tool-command <路徑>  AI 命令列工具的執行檔（預設依工具自動尋找；或 ONDEN_AI_TOOL_COMMAND）
  --name <服務名>        外部模式：那個 AI 服務的名稱，顯示在設定 › AI（或 ONDEN_AI_SERVICE_NAME）
  --provider <公司>      外部模式：那個 AI 服務是哪家公司的（或 ONDEN_AI_SERVICE_PROVIDER）
  --wait <秒>            external next 最多等幾秒（0–25，預設 25）

換新連線碼：到 Onden 的「設定 › AI」取得，然後  onden-ai-answerer rekey --key-file <路徑>  貼上（或用管線送進標準輸入）。
同一個 AI 在好幾台電腦上回答時，每一台都要換。

連線碼只從檔案讀取：不會出現在命令列、記錄或任何其他檔案。`;

/** What the owner reads on the consent page: the tool's name when it was chosen, and which computer. Finding out which
 * tool is installed runs a self-check, so `login` does not. @param {string | undefined} tool @param {string | undefined} command */
export function signInName(tool, command, host = hostname()) {
  const id = tool ?? (command ? inferAdapterId(command) : undefined);
  const label = createAdapters().find((a) => a.id === id)?.label ?? "回答程式";
  return `${label} (${host})`;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [name, inline] = a.slice(2).split(/=(.*)/s);
      options[name] = inline ?? argv[++i] ?? "";
    } else positional.push(a);
  }
  return { options, command: positional[0] ?? "run", positional: positional.slice(1) };
}

/**
 * @param {string[]} argv @param {NodeJS.ProcessEnv} env
 * @param {{ out?: (line: string) => void, err?: (line: string) => void, readCode?: () => Promise<string>, readStdin?: () => Promise<string>, fetch?: typeof globalThis.fetch, now?: () => number, sleep?: (ms: number) => Promise<unknown> }} [io]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, env, io = {}) {
  const { out = console.log, err = console.error, readStdin = readAllStdin, fetch, now, sleep } = io;
  const { options, command, positional } = parseArgs(argv);
  if (command === "help" || "help" in options || argv.includes("-h")) { out(HELP); return 0; }
  const tool = options.tool || env.ONDEN_AI_TOOL || undefined;
  const toolCommand = options["tool-command"] || env.ONDEN_AI_TOOL_COMMAND || undefined;

  if (command === "status") {
    let code = 0;
    if (process.platform === "linux") {
      const s = await service.status();
      out(`背景服務：${s.active}（開機自動啟動：${s.enabled}）`);
      code = s.active === "active" ? 0 : 3;
    }
    const recorded = await readState(stateFilePath(env));
    if (recorded) {
      out(`回答程式：${STATE_WORDS[/** @type {keyof typeof STATE_WORDS} */ (recorded.state)] ?? recorded.state}（${recorded.since} 起）`);
      if (recorded.state === "refused") { out("這台電腦的 AI 連線碼被拒絕了：請到 Onden 的「設定 › AI」取得新的，再執行 onden-ai-answerer rekey。"); code ||= 4; }
    } else if (process.platform !== "linux") { err(service.NOT_SUPPORTED); return 2; }
    return code;
  }
  if (command === "rekey") {
    const keyFile = options["key-file"] || env.ONDEN_AI_KEY_FILE;
    if (!keyFile) { err("請用 --key-file 指定存放連線碼的檔案。"); return 1; }
    const input = io.readCode ? await io.readCode() : await readCodeFromStdin();
    try { await writeConnectionCode(keyFile, input); } catch (error) { err(/** @type {Error} */ (error).message); return 1; }
    const restarted = process.platform === "linux" && await service.restart();
    out(restarted ? "已換上新的連線碼，背景服務已重啟。" : "已換上新的連線碼。若程式正在執行，請重新啟動它。");
    return 0;
  }
  if (command === "uninstall") {
    if (process.platform !== "linux") { err(service.NOT_SUPPORTED); return 2; }
    await service.uninstall(undefined);
    out("已移除背景服務。連線碼檔案沒有動，需要的話請自己刪除。");
    return 0;
  }
  if (command === "login") {
    const at = parseServerAddress(options.server || env.ONDEN_SERVER_URL || "");
    if (!at.ok) { err(at.message); return 1; }
    const file = options["key-file"] || env.ONDEN_AI_KEY_FILE;
    if (!file) { err("請用 --key-file 指定要把登入資料存在哪個檔案。"); return 1; }
    try {
      await signIn({ keyFile: file, baseUrl: at.baseUrl, name: signInName(tool, toolCommand), out, fetch, now, sleep });
    } catch (error) { err(/** @type {Error} */ (error).message); return 1; }
    const restarted = process.platform === "linux" && await service.restart();
    out(restarted ? "已連上，背景服務已重啟。" : "已連上。執行 onden-ai-answerer run 開始回答。");
    return 0;
  }
  if (command === "external") {
    return runExternal({
      command: positional[0] ?? "", positional: positional.slice(1), options, env, out, err, readStdin, fetch, now, sleep,
      server: () => parseServerAddress(env.ONDEN_SERVER_URL || ""),
      connectionCode: () => {
        const keyFile = options["key-file"] || env.ONDEN_AI_KEY_FILE;
        const at = parseServerAddress(env.ONDEN_SERVER_URL || "");
        return keyFile && at.ok ? connectionSource({ keyFile, baseUrl: at.baseUrl, fetch, now })() : Promise.reject(new Error("請用 --key-file 指定存放連線碼的檔案。"));
      },
    });
  }
  if (command !== "run" && command !== "install") { err(`不認得的指令：${command}\n\n${HELP}`); return 1; }

  const address = parseServerAddress(options.server || env.ONDEN_SERVER_URL || "");
  if (!address.ok) { err(address.message); return 1; }
  const keyFile = options["key-file"] || env.ONDEN_AI_KEY_FILE;
  if (!keyFile) { err("請用 --key-file 指定存放連線碼的檔案。"); return 1; }
  try { await readConnectionCode(keyFile); } catch (error) { err(/** @type {Error} */ (error).message); return 1; }

  const detected = await detectAdapter({ tool, command: toolCommand, env });
  if (!detected.ok) { err(detected.message); return 1; }
  const adapter = detected.adapter;

  if (command === "install") {
    if (process.platform !== "linux") { err(service.NOT_SUPPORTED); return 2; }
    const { resolve } = await import("node:path");
    const file = await service.install({
      nodePath: process.execPath, cliPath: resolve(fileURLToPath(import.meta.url), "../../bin/onden-ai-answerer.mjs"),
      server: address.baseUrl, keyFile: resolve(keyFile),
      tool: adapter.id,
      toolCommand: detected.command, // the absolute path found now: a background service does not get this shell's PATH
    });
    out(`已安裝並啟動背景服務（${file}）。看狀態：onden-ai-answerer status。\n若要在沒有登入桌面時也持續運作，請執行一次：loginctl enable-linger`);
    return 0;
  }

  const controller = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => controller.abort());
  const stamp = () => new Date().toISOString().slice(11, 19);
  out(`開始等問題（${address.baseUrl}，使用 ${adapter.label}）。按 Ctrl+C 結束。`);
  const record = createStateRecorder(stateFilePath(env));
  await runLoop({
    client: createClient({ baseUrl: address.baseUrl, connectionCode: connectionSource({ keyFile, baseUrl: address.baseUrl, fetch }), report: managedReport(adapter) }), adapter, baseUrl: address.baseUrl,
    log: (line) => out(`${stamp()} ${line}`), signal: controller.signal,
    onState: (state) => { void record(state); },
    onRefusedStreak: () => { void desktopNotify(REFUSED_NOTICE); },
  });
  return 0;
}


/** Everything on standard input; nothing when it is a terminal (no answer was piped in). */
async function readAllStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** The new code from standard input (a pipe, or typed then Ctrl+D): never from the command line, where others could read it. */
async function readCodeFromStdin() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}
