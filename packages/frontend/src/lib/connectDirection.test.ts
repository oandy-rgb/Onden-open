import { describe, expect, it } from "vitest";
import { orientConnection } from "./connectDirection";

// React Flow（Loose 模式）從 target handle 開始拖時，回報的 source 是放開處的卡。
describe("orientConnection", () => {
  it("從 source handle 開始拖：起點 → 終點", () => {
    expect(orientConnection({ source: "A", target: "B" }, { nodeId: "A", handleType: "source" })).toEqual({ fromId: "A", toId: "B" });
  });
  it("從 target handle 開始拖：回報被對調，仍是起點 → 終點", () => {
    expect(orientConnection({ source: "B", target: "A" }, { nodeId: "A", handleType: "target" })).toEqual({ fromId: "A", toId: "B" });
  });
  it("沒有起點資訊時沿用回報的方向", () => {
    expect(orientConnection({ source: "A", target: "B" }, null)).toEqual({ fromId: "A", toId: "B" });
  });
  it("連到自己或缺端點不成線", () => {
    expect(orientConnection({ source: "A", target: "A" }, null)).toBeNull();
    expect(orientConnection({ source: null as unknown as string, target: "A" }, null)).toBeNull();
  });
});
