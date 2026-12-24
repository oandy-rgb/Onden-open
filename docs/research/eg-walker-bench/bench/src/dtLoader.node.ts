// diamond-types（作者的 Rust 版，WASM 綁定）載入：Node 版。
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
export type Dt = typeof import("diamond-types-node");
export async function loadDt(): Promise<Dt> {
  const require = createRequire(import.meta.url);
  return require("diamond-types-node") as Dt;
}
/** 一個全新的 wasm 實例。diamond-types 當掉（Rust panic）之後，同一個實例的每個呼叫都會壞掉，只能換一個。 */
export function reloadDt(): Dt {
  const require = createRequire(import.meta.url);
  delete require.cache[require.resolve("diamond-types-node")];
  return require("diamond-types-node") as Dt;
}
export function dtWasmBytes(): Uint8Array {
  const require = createRequire(import.meta.url);
  return new Uint8Array(readFileSync(require.resolve("diamond-types-node/dt_bg.wasm")));
}
