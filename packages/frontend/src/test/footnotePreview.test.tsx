// @vitest-environment jsdom
// 註腳編號用現在的懸浮預覽：編輯器認得編號，閱讀畫面的滑鼠、手指、鍵盤叫得出同一個窗。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import OverviewPreview from "../components/OverviewPreview";
import { previewAt, type LinkFollowEnv } from "../lib/editorLinkFollow";
import { createHoverController } from "../lib/linkHoverPreview";

const env: LinkFollowEnv = { resolveNote: () => null, selfId: () => "n1", openWikilink: () => {} };
const NOTE = "甲[^來源] 乙[^長] `[^來源]`\n\n[^來源]: **粗**的出處\n[^長]: 第一段\n\n    第二段，見[^深]。\n[^深]: 更深\n";

describe("previewAt（編輯器）", () => {
  const state = EditorState.create({ doc: NOTE });
  const at = (words: string) => previewAt(state, NOTE.indexOf(words) + 1, env);

  it("指到編號：回那一條與這篇的文字", () => {
    expect(at("[^來源]")?.preview).toEqual({ noteId: "n1", footnote: "來源", text: NOTE });
  });
  it("程式碼裡的、定義行的記號、一般的字：沒有", () => {
    expect(previewAt(state, NOTE.indexOf("`[^") + 2, env)).toBeNull();
    expect(at("[^深]: ")).toBeNull();
    expect(previewAt(state, 0, env)).toBeNull();
  });
});

describe("預覽的規則：手指點與鍵盤焦點", () => {
  const link = { key: "k", target: "t" };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const make = (depth = 1) => {
    const show = vi.fn(), hide = vi.fn();
    return { c: createHoverController<string>({ depth, show, hide }), show, hide };
  };

  it("點一下立刻開；第三層不開", () => {
    const { c, show } = make();
    c.press({ pointerType: "touch" });
    expect(c.clickLink(link)).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
    expect(c.clickLink(link)).toBe(false); // 沒有新的按下：滑鼠、鍵盤照舊走連結
    const third = make(3);
    third.c.press({ pointerType: "touch" });
    third.c.clickLink(link);
    expect(third.show).not.toHaveBeenCalled();
  });
  it("焦點停夠久才開，離開就收", () => {
    const { c, show, hide } = make();
    c.focusLink(link);
    vi.advanceTimersByTime(499);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    c.blurLink();
    vi.advanceTimersByTime(250);
    expect(hide).toHaveBeenCalledTimes(1);
  });
});

describe("閱讀畫面", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });
  const read = () => render(<OverviewPreview draft={NOTE} nodes={[]} from={{ id: "n1", space_id: "s" }} onOpenWikilink={() => {}} />);
  const numbers = () => Array.from(document.querySelectorAll<HTMLAnchorElement>(".obsidian-preview [data-link-footnote]"));
  const window_ = () => document.querySelector<HTMLElement>(".link-preview-footnote");
  const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const press = (el: Element, pointerType: string) => fireEvent(el, Object.assign(new MouseEvent("pointerdown", { bubbles: true }), { pointerType }));
  const hover = (el: Element) => fireEvent(el, Object.assign(new MouseEvent("pointermove", { bubbles: true, buttons: 0 }), { pointerType: "mouse" }));

  it("滑鼠停在編號上：同一個窗顯示那條註腳", async () => {
    read();
    expect(numbers()).toHaveLength(3); // 內文兩個，文末清單裡的註腳又引了一個
    hover(numbers()[0]!);
    await wait(500);
    const box = window_()!;
    expect(box.textContent).toContain("粗的出處");
    expect(box.querySelector("strong")?.textContent).toBe("粗");
    expect(screen.getByRole("group", { name: /Footnote preview|註腳預覽/ })).toBeTruthy();
    // 窗裡只有那條註腳：沒有內文、清單、回到內文的箭頭。
    expect(box.textContent?.trim()).toBe("粗的出處");
  });

  it("手指點編號：開窗、不跳到文末；滑鼠點：照舊跳", async () => {
    read();
    press(numbers()[0]!, "mouse");
    expect(fireEvent.click(numbers()[0]!)).toBe(true);
    await wait(0);
    expect(window_()).toBeNull();
    press(numbers()[0]!, "touch");
    expect(fireEvent.click(numbers()[0]!)).toBe(false);
    await wait(0);
    expect(window_()?.textContent).toContain("粗的出處");
  });

  it("註腳裡的註腳再開一層，編號和原文一樣", async () => {
    read();
    press(numbers()[1]!, "touch");
    fireEvent.click(numbers()[1]!);
    await wait(0);
    const inner = window_()!.querySelector<HTMLAnchorElement>("[data-link-footnote]")!;
    expect(inner.textContent).toBe("3"); // 和原文同號
    press(inner, "touch");
    fireEvent.click(inner);
    await wait(0);
    const boxes = document.querySelectorAll(".link-preview-footnote");
    expect(boxes).toHaveLength(2);
    expect(boxes[1]!.textContent).toContain("更深");
  });

  it("窗照原文畫：`key:: value` 行、前面註腳占掉的號碼、跳脫的標籤、沒收尾的區塊", async () => {
    const draft = "a[^a] b[^b] c[^x\\]y]\n\n[^a]: 甲[^c]\n[^b]: 出處:: 課本[^d]\n[^x\\]y]: <div>\n[^c]: C\n[^d]: D\n";
    render(<OverviewPreview draft={draft} nodes={[]} onOpenWikilink={() => {}} />);
    const open = async (n: number) => {
      const link = numbers()[n]!;
      press(link, "touch");
      fireEvent.click(link);
      await wait(0);
      return window_()!;
    };
    const second = await open(1);
    const drawn = Array.from(document.querySelectorAll(".obsidian-preview [data-footnotes] li"))[1]!.querySelector("sup")!.textContent;
    expect(second.textContent?.trim()).toBe(`出處:: 課本${drawn}`); // 和原文同號
    expect(second.textContent).not.toContain("↩");
    fireEvent.keyDown(document, { key: "Escape" });
    await wait(0);
    const third = await open(2);
    expect(third.textContent).not.toContain("[^");
    expect(third.textContent).not.toContain("↩");
  });

  it("步驟圖與嵌入裡的編號是另一段文字：沒有預覽", async () => {
    render(<OverviewPreview draft={"外[^1]\n\n[^1]: 外面\n\n````steps\n## 一\n內[^1]\n\n[^1]: 步驟裡\n````\n"} nodes={[]} onOpenWikilink={() => {}} />);
    await act(async () => { await vi.dynamicImportSettled(); });
    await wait(50);
    const inside = numbers().find((a) => a.closest(".md-steps"))!;
    expect(inside).toBeTruthy();
    press(inside, "touch");
    expect(fireEvent.click(inside)).toBe(true);
    await wait(0);
    expect(window_()).toBeNull();
  });

  it("手指按過沒點，之後鍵盤 Enter 照舊跳", () => {
    read();
    press(numbers()[0]!, "touch");
    fireEvent.keyDown(numbers()[0]!, { key: "Enter" });
    expect(fireEvent.click(numbers()[0]!)).toBe(true);
  });

  it("Esc 收起", async () => {
    read();
    press(numbers()[0]!, "touch");
    fireEvent.click(numbers()[0]!);
    await wait(0);
    fireEvent.keyDown(document, { key: "Escape" });
    await wait(0);
    expect(window_()).toBeNull();
  });
});
