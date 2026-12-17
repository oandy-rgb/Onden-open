// The connection code is read from a file and from nowhere else: never an argument, never logged, never copied.
import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises";

/** A file other users can read is refused (POSIX). Shared by the connection code and external mode's state file.
 * @param {string} path @param {string} what how the message names the file @returns {Promise<boolean>} false when there is no file */
export async function assertPrivateFile(path, what) {
  let info;
  try { info = await stat(path); } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return false;
    throw new Error(`讀不到${what}：${path}`);
  }
  if (!info.isFile()) throw new Error(`${what}不是一般檔案：${path}`);
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw new Error(`${what}的權限太寬（其他使用者讀得到）。請執行：chmod 600 ${path}`);
  }
  return true;
}

/** @param {string} path @returns {Promise<string>} */
export async function readConnectionCode(path) {
  if (!(await assertPrivateFile(path, "連線碼檔案"))) throw new Error(`讀不到連線碼檔案：${path}`);
  const code = (await readFile(path, "utf8")).trim();
  if (!code) throw new Error(`連線碼檔案是空的：${path}`);
  return code;
}

/** Replace the code in the key file (a new code from 設定 › AI). Written beside it and renamed over it, readable by the owner only,
 *  so a running answerer never reads half a code. @param {string} path @param {string} code */
export async function writeConnectionCode(path, code) {
  const trimmed = code.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error("連線碼看起來不完整（不能是空的，也不能含空白）。請把整串複製過來。");
  const temporary = `${path}.new`;
  await writeFile(temporary, `${trimmed}\n`, { mode: 0o600 });
  if (process.platform !== "win32") await chmod(temporary, 0o600);
  await rename(temporary, path);
}
