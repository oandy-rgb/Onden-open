// 「一份資料同時只有一個後端開著」的規則只在這裡。不依賴 Electron。
//
//   const release = await holdDataFolder(userData, { onAskedToStop });   // 拿不到就丟 DataFolderInUse
//
// 拿著的人在本機通道上聽。行程一結束（含被強制結束、當掉）系統就不再有人聽，所以不會留下打不開的鎖，也不看 pid（編號會被別的程式重用）。
//   unix socket：每個想拿的人各用一個不重複的名字 owner-<亂數>.sock。先聽好才改成這個名字，再看有沒有別人也在聽：有就退出、稍後再試。
//     兩個同時來時，至少後到的那個看得到先到的。叫 owner-*.sock 卻沒人聽的一定是死的，名字不會再被用，刪掉不會刪到別人的。
//   Windows：named pipe，名字固定，系統保證只有一個聽得到，不留檔案。
// 別人拿著時：送出這份資料夾裡的通行碼（owner-token，只有讀得到這份資料的人有）請它停，等它放掉。
// 只請它正常結束，從不強制結束任何行程；時間到了還拿著就丟錯，資料不開。
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

/** 比後端自己的 8 秒強制結束長（serverEntry.mjs）。 */
const WAIT_MS = 15_000;
const RETRY_MS = 100;
/** unix socket 的路徑上限（macOS 104、Linux 108）以下。 */
const MAX_SOCKET_PATH = 100;
const SOCKET_NAME = /^owner-[0-9a-f]{8}\.sock$/;

export class DataFolderInUse extends Error {
  /** @param {string} root */
  constructor(root) {
    super(`another Onden backend still has ${root} open`);
    this.name = "DataFolderInUse";
  }
}

/** 同一個資料夾（不管用哪條路徑指到它）得到同一個識別。 @param {string} root */
function identify(root) {
  const real = realpathSync.native(root);
  return { real, id: createHash("sha256").update(process.platform === "win32" ? real.toLowerCase() : real).digest("hex").slice(0, 24) };
}

/** unix socket 放哪個資料夾：資料夾裡；路徑太長就放固定的 /tmp（不用 TMPDIR：兩次啟動的環境不同也要算出同一個地方）。 @param {string} root */
export function socketDir(root) {
  const { real, id } = identify(root);
  return Buffer.byteLength(join(real, "owner-00000000.sock")) <= MAX_SOCKET_PATH ? real : `/tmp/onden-data-${id}`;
}

/**
 * @param {string} root 資料夾（<userData>）
 * @param {{ onAskedToStop?: () => void, waitMs?: number }} [options] onAskedToStop：拿到之後，有人要用這份資料時呼叫
 * @returns {Promise<() => void>} 放掉
 */
export async function holdDataFolder(root, { onAskedToStop, waitMs = WAIT_MS } = {}) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const tokenFile = join(root, "owner-token");
  const token = randomBytes(24).toString("hex");
  let held = false;
  const answer = () => createServer((socket) => {
    let heard = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      heard += chunk;
      if (held && heard === `${token}\n`) onAskedToStop?.();
      if (heard.length > token.length || heard.includes("\n")) socket.destroy();
    });
  });
  const claim = process.platform === "win32" ? claimPipe : claimSocket;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const release = await claim(root, answer(), () => readToken(tokenFile));
    if (release) {
      try {
        writeFileSync(tokenFile, token, { mode: 0o600 });
      } catch (error) {
        release();
        throw error;
      }
      held = true;
      return release;
    }
    if (Date.now() >= deadline) throw new DataFolderInUse(root);
    // 兩個同時來會互相看到、一起退出：等的時間錯開。
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * (0.5 + Math.random())));
  }
}

/** @param {import("node:net").Server} server @param {string} address @returns {Promise<void>} */
function listen(server, address) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.unref();
      resolve();
    });
  });
}

/** 拿到回傳放掉的函式；別人拿著（已請它停）回傳 null。
 *  @param {string} root @param {import("node:net").Server} server @param {() => string} theirToken @returns {Promise<(() => void) | null>} */
async function claimPipe(root, server, theirToken) {
  const address = `\\\\.\\pipe\\onden-data-${identify(root).id}`;
  try {
    await listen(server, address);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EADDRINUSE") throw error;
    await askToStop(address, theirToken());
    return null;
  }
  return () => void server.close();
}

/** 同上，unix socket 版（見檔頭）。 @param {string} root @param {import("node:net").Server} server @param {() => string} theirToken @returns {Promise<(() => void) | null>} */
async function claimSocket(root, server, theirToken) {
  const dir = socketDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomBytes(4).toString("hex");
  const mine = `owner-${id}.sock`;
  await listen(server, join(dir, `o-${id}`));
  const release = () => {
    rmSync(join(dir, mine), { force: true });
    server.close();
  };
  renameSync(join(dir, `o-${id}`), join(dir, mine));
  let others = false;
  for (const name of readdirSync(dir)) {
    if (name === mine || !SOCKET_NAME.test(name)) continue;
    if (await askToStop(join(dir, name), theirToken())) others = true;
    else rmSync(join(dir, name), { force: true });
  }
  if (!others) return release;
  release();
  return null;
}

/** @param {string} tokenFile */
function readToken(tokenFile) {
  try { return readFileSync(tokenFile, "utf8"); } catch { return ""; }
}

/** 請拿著的人停。回傳 false＝那個位址沒有人聽（含根本不是 socket 的檔）。 @param {string} address @param {string} token @returns {Promise<boolean>} */
function askToStop(address, token) {
  return new Promise((resolve) => {
    const socket = connect(address);
    socket.once("connect", () => {
      socket.end(`${token}\n`);
      resolve(true);
    });
    socket.on("error", (error) => resolve(!["ECONNREFUSED", "ENOENT", "ENOTSOCK"].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? "")));
  });
}
