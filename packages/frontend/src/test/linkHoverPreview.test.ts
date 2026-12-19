import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHoverController } from "../lib/linkHoverPreview";
import { PEN_HOVER_IDLE_MS } from "../lib/ink";

const mouse = { pointerType: "mouse", buttons: 0 };
const pen = { pointerType: "pen", buttons: 0 };
const A = { key: "a", target: "A" };
const B = { key: "b", target: "B" };

function setup(depth = 1) {
  const shown: string[] = [];
  const hides = vi.fn();
  const c = createHoverController<string>({ depth, show: (l) => shown.push(l.target), hide: hides });
  return { c, shown, hides };
}

// 規則寫在議題裡的數字：停 500 ms 開、離開 250 ms 後收、最多兩層。
const HOVER_OPEN_MS = 500, HOVER_CLOSE_MS = 250, MAX_PREVIEW_DEPTH = 2;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("連結懸浮預覽的規則", () => {
  it("滑鼠停夠久才開", () => {
    const { c, shown } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(["A"]);
  });

  it("滑鼠在同一個連結上一直移動，不重算等待時間", () => {
    const { c, shown } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS - 100);
    c.overLink(mouse, A);
    vi.advanceTimersByTime(100);
    expect(shown).toEqual(["A"]);
  });

  it("沒停夠就離開，不開", () => {
    const { c, shown } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS - 10);
    c.leaveLink(mouse);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(shown).toEqual([]);
  });

  it("筆懸空停夠久也開", () => {
    const { c, shown } = setup();
    c.overLink(pen, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(shown).toEqual(["A"]);
  });

  it("手指永遠不開，也不影響已經開著的預覽", () => {
    const { c, shown, hides } = setup();
    const touch = { pointerType: "touch", buttons: 0 };
    c.overLink(touch, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS * 4);
    expect(shown).toEqual([]);
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.leaveLink(touch); c.leaveCard(touch); c.press(touch);
    vi.advanceTimersByTime(HOVER_CLOSE_MS * 4);
    expect(shown).toEqual(["A"]);
    expect(hides).not.toHaveBeenCalled();
  });

  it("按著鍵的筆（側鍵）和按著鍵的滑鼠（拖選）不開", () => {
    const { c, shown } = setup();
    c.overLink({ pointerType: "pen", buttons: 2 }, A);
    c.overLink({ pointerType: "mouse", buttons: 1 }, B);
    vi.advanceTimersByTime(HOVER_OPEN_MS * 2);
    expect(shown).toEqual([]);
  });

  it("等待中筆按了側鍵，取消還沒開的預覽", () => {
    const { c, shown } = setup();
    c.overLink(pen, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS - 10);
    c.overLink({ pointerType: "pen", buttons: 2 }, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(shown).toEqual([]);
  });

  it("離開連結後一小段時間才收；移進預覽窗不收", () => {
    const { c, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.leaveLink(mouse);
    vi.advanceTimersByTime(HOVER_CLOSE_MS - 1);
    c.overCard(mouse);
    vi.advanceTimersByTime(HOVER_CLOSE_MS * 10);
    expect(hides).not.toHaveBeenCalled();
    c.leaveCard(mouse);
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(hides).toHaveBeenCalledTimes(1);
  });

  it("離開連結又不進預覽窗，收起", () => {
    const { c, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.leaveLink(mouse);
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(hides).toHaveBeenCalledTimes(1);
  });

  it("回到同一個連結就不收", () => {
    const { c, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.leaveLink(mouse);
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_CLOSE_MS * 4);
    expect(hides).not.toHaveBeenCalled();
  });

  it("筆碰到螢幕就收起", () => {
    const { c, hides } = setup();
    c.overLink(pen, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.press(pen);
    expect(hides).toHaveBeenCalledTimes(1);
  });

  it("筆的懸停事件停了就收；事件一直來就不收", () => {
    const { c, hides } = setup();
    c.overLink(pen, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(PEN_HOVER_IDLE_MS - 50); c.overLink(pen, A); }
    expect(hides).not.toHaveBeenCalled();
    c.overCard(pen);
    vi.advanceTimersByTime(PEN_HOVER_IDLE_MS);
    expect(hides).toHaveBeenCalledTimes(1);
  });

  it("滑鼠不受懸停事件停下來的影響", () => {
    const { c, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS + PEN_HOVER_IDLE_MS * 5);
    expect(hides).not.toHaveBeenCalled();
  });

  it("換到另一個連結：舊的收起，新的等夠久才開", () => {
    const { c, shown, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.leaveLink(mouse);
    c.overLink(mouse, B);
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(hides).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(shown).toEqual(["A", "B"]);
  });

  it("第三層不開", () => {
    const { c, shown } = setup(MAX_PREVIEW_DEPTH + 1);
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS * 2);
    expect(shown).toEqual([]);
    const second = setup(MAX_PREVIEW_DEPTH);
    second.c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(second.shown).toEqual(["A"]);
  });

  it("dispose 之後不再開或收", () => {
    const { c, shown } = setup();
    c.overLink(mouse, A);
    c.dispose();
    vi.advanceTimersByTime(HOVER_OPEN_MS * 2);
    expect(shown).toEqual([]);
  });
});

describe("dismiss", () => {
  it("Esc、返回、打字、捲動：不管用什麼指標都立刻收起，也取消還沒開的", () => {
    const { c, shown, hides } = setup();
    c.overLink(mouse, A);
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    c.dismiss();
    expect(hides).toHaveBeenCalledTimes(1);
    c.overLink(pen, B);
    c.dismiss();
    vi.advanceTimersByTime(HOVER_OPEN_MS * 2);
    expect(shown).toEqual(["A"]);
  });
});
