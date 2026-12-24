// 語意搜尋執行環境：打包用不到的部分，以及另外裝的套件有沒有授權條款（stage.mjs 裝完後呼叫）。
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * onnxruntime-node 在一個 npm 套件裡帶了所有平台的執行檔：只留這次打包的那一個。
 * onnxruntime-web 是瀏覽器版；@huggingface/transformers 的 Node 入口只用 onnxruntime-node（瀏覽器版的程式已併在它自己的檔案裡）。
 * @param {string} nodeModules @param {string} platform @param {string} arch
 */
export function keepOnlyThisPlatform(nodeModules, platform, arch) {
  const bin = join(nodeModules, "onnxruntime-node/bin");
  let kept = false;
  for (const api of readdirSync(bin)) {
    for (const os of readdirSync(join(bin, api))) {
      for (const cpu of readdirSync(join(bin, api, os))) {
        if (os === platform && cpu === arch) kept = true;
        else rmSync(join(bin, api, os, cpu), { recursive: true });
      }
    }
  }
  if (!kept) throw new Error(`onnxruntime-node 沒有 ${platform}-${arch} 的執行檔`);
  const web = join(nodeModules, "onnxruntime-web");
  if (existsSync(web)) rmSync(web, { recursive: true });
}

/** 套件本身沒有附授權檔的：條款在 packages/backend/notices/ 的哪一個檔。 */
const LICENCE_IN_NOTICES = { "onnxruntime-common": "onnxruntime-LICENSE.txt", "onnxruntime-node": "onnxruntime-LICENSE.txt", "onnxruntime-web": "onnxruntime-LICENSE.txt" };

/**
 * 不在 package-lock.json 裡的套件（語意搜尋另外裝的那些）沒有別的地方檢查授權：每一個要自己帶授權檔，
 * 或在 notices 有一份。少了就讓打包失敗。
 * @param {string} server 有 node_modules 的資料夾 @param {Record<string, unknown>} locked lockfile 的 `packages` @param {string} notices
 */
export function assertLicenceTexts(server, locked, notices) {
  const missing = [];
  const walk = (modules) => {
    if (!existsSync(join(server, modules))) return;
    for (const entry of readdirSync(join(server, modules))) {
      if (entry.startsWith(".")) continue;
      for (const name of entry.startsWith("@") ? readdirSync(join(server, modules, entry)).map((n) => `${entry}/${n}`) : [entry]) {
        const at = `${modules}/${name}`;
        if (!existsSync(join(server, at, "package.json"))) continue;
        const listed = LICENCE_IN_NOTICES[name];
        const has = at in locked || readdirSync(join(server, at)).some((file) => /^(licen[cs]e|copying|notice)/i.test(file))
          || (listed !== undefined && existsSync(join(notices, listed)));
        if (!has) missing.push(name);
        walk(`${at}/node_modules`);
      }
    }
  };
  walk("node_modules");
  if (missing.length) throw new Error(`這些套件沒有授權條款可以跟著散布：${missing.join("、")}（放進 packages/backend/notices/，再記在 slimRuntime.mjs）`);
}
