// 白板拖線：箭頭永遠從「開始拖的那張卡」指向「放開的那張卡」。
// 每個位置疊了 source 與 target 兩個 handle，且連線模式是 Loose，所以從 target
// handle 開始拖時，React Flow 回報的 source／target 會對調；這裡依起點把方向還原。
import type { Connection, OnConnectStartParams } from "@xyflow/react";

export type ConnectFrom = Pick<OnConnectStartParams, "nodeId" | "handleType">;

export function orientConnection(
  { source, target }: Pick<Connection, "source" | "target">,
  from: ConnectFrom | null,
): { fromId: string; toId: string } | null {
  if (!source || !target || source === target) return null;
  // 起點是 target handle，且回報的 source 是放開處的卡 → 對調回來。
  if (from?.handleType === "target" && from.nodeId === target) return { fromId: target, toId: source };
  return { fromId: source, toId: target };
}
