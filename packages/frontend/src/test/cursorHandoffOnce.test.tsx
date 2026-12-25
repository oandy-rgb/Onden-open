// A jump's caret (lib/cursorHandoff) is applied once: what the person types afterwards goes where their caret is,
// an empty range (a paragraph link) still scrolls there, and a jump that fails is not tried again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import MarkdownEditor from "../components/MarkdownEditor";
import { setPendingCursor } from "../lib/cursorHandoff";
import { followLink, linkAt } from "../lib/editorLinkFollow";
import { SESSION_KEYS, readSession } from "../lib/sessionPrefs";

const device = vi.hoisted(() => ({ coarse: false, revealFails: false }));
vi.mock("../lib/mediaQuery", async (original) => ({ ...await original<typeof import("../lib/mediaQuery")>(), isCoarsePointer: () => device.coarse }));
vi.mock("../lib/editorFind", async (original) => {
  const actual = await original<typeof import("../lib/editorFind")>();
  return { ...actual, revealRange: (...args: Parameters<typeof actual.revealRange>) => {
    if (device.revealFails) throw new Error("reveal failed");
    actual.revealRange(...args);
  } };
});

const TEXT = "第一行\n\n中間\n\n目標段\n";
const AT = TEXT.indexOf("目標段");
const PENDING = SESSION_KEYS.pendingCursor("n1");

function Host({ start = TEXT }: { start?: string }) {
  const [value, setValue] = useState(start);
  return <MarkdownEditor nodeKey="n1" value={value} onChange={setValue} nodes={[]} onMediaInsert={async () => null} />;
}
const viewIn = (root: HTMLElement) => EditorView.findFromDOM(root.querySelector(".cm-editor") as HTMLElement)!;

/** Put the caret at the start of the first line and type, one key at a time. */
function typeAtTop(view: EditorView, keys: string) {
  act(() => { view.dispatch({ selection: { anchor: 0 }, userEvent: "select.pointer" }); });
  for (const key of keys) {
    act(() => {
      const at = view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert: key }, selection: { anchor: at + 1 }, userEvent: "input.type" });
    });
  }
}

/** Where the dispatches that went through (a throwing one changes nothing) asked the page to scroll. */
const scrolledTo = (spy: { mock: { calls: unknown[][]; results: { type: string }[] } }) => spy.mock.calls
  .filter((_call, i) => spy.mock.results[i]?.type === "return").flat()
  .flatMap((spec) => [(spec as { effects?: unknown }).effects].flat())
  .map((effect) => (effect as { value?: { range?: { head: number } } } | undefined)?.value?.range?.head)
  .filter((head) => head !== undefined);

beforeEach(() => { sessionStorage.clear(); device.coarse = false; device.revealFails = false; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe.each([["電腦", false], ["手機", true]])("游標交接只用一次（%s）", { timeout: 30_000 }, (_name, coarse) => {
  beforeEach(() => { device.coarse = coarse; });

  it("段落連結帶過來之後，打 qwer 四個字都在第一行", () => {
    setPendingCursor("n1", AT, AT);
    const view = viewIn(render(<Host />).container);
    expect(view.state.selection.main.head).toBe(AT);
    expect(readSession(PENDING)).toBeNull();
    typeAtTop(view, "qwer");
    expect(view.state.doc.toString()).toBe("qwer" + TEXT);
  });

  it("空範圍放游標並捲到那裡，版面量完後再對準", async () => {
    const dispatch = vi.spyOn(EditorView.prototype, "dispatch");
    setPendingCursor("n1", AT);
    const view = viewIn(render(<Host />).container);
    expect(view.state.selection.main.head).toBe(AT);
    // The editor dispatches through its own `dispatch`, so the calls are seen on the prototype.
    expect(scrolledTo(dispatch)).toContain(AT);
    expect(view.dom.querySelector(".cm-findFlash")).toBeNull();
    // The first scroll can be made before the lines are measured (e2e/browser-app/partLinkJump.mjs sees the page).
    await vi.waitFor(() => expect(scrolledTo(dispatch).filter((at) => at === AT).length).toBeGreaterThan(1));
  });

  it("人一動手（按鍵）就不再把畫面拉回那一段", async () => {
    const dispatch = vi.spyOn(EditorView.prototype, "dispatch");
    setPendingCursor("n1", AT, AT);
    render(<Host />);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
    for (let frame = 0; frame < 6; frame++) await new Promise((done) => requestAnimationFrame(done));
    expect(scrolledTo(dispatch).filter((at) => at === AT)).toHaveLength(1);
  });

  it("從編輯器裡點 [[筆記/段落]]（editorLinkFollow）帶過去，也一樣", () => {
    const source = new EditorView({ state: EditorState.create({ doc: "[[目標筆記/目標段]]", extensions: [markdown({ base: markdownLanguage })] }) });
    followLink(source, linkAt(source.state, 3)!, {
      resolveNote: () => null, selfId: () => "source", openWikilink: vi.fn(),
      partTarget: () => ({ noteId: "n1", title: "目標筆記", at: AT }),
    });
    const view = viewIn(render(<Host />).container);
    expect(view.state.selection.main.head).toBe(AT);
    typeAtTop(view, "qwer");
    expect(view.state.doc.toString()).toBe("qwer" + TEXT);
  });

  it("套用失敗：錯誤照樣丟出來，之後不再套第二次", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    device.revealFails = true;
    setPendingCursor("n1", AT, AT + 3);
    expect(() => render(<Host />)).toThrow("reveal failed");
    expect(readSession(PENDING)).toBeNull();
  });
});
