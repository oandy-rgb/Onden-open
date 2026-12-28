// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo, undoDepth } from "@codemirror/commands";
import { BLOCK_PARSE_MAX } from "@onden/markdown";
import MarkdownEditor from "../components/MarkdownEditor";
import { dragBlock } from "../lib/editorBlockMove";
import { blockSlot } from "../lib/editorBlockSlot";
import { toggleHeadingFold } from "../lib/editorFold";

// Dragging a paragraph by its handle: the room that opens where it would land (lib/editorBlockSlot), and every way out
// of a drag. jsdom lays nothing out: the editor's own estimated line heights place the lines, which is all a drag reads.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1_000_000, width: 800, height: 1_000_000, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [{ ...rect, right: 0, bottom: 0, width: 0, height: 0 }] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => ({ ...rect, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;

beforeEach(() => {
  // The page is what scrolls here; how much of it shows is its client height.
  vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 1_000_000 });
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document.documentElement, "clientHeight");
});

function setup(value: string) {
  const onChange = vi.fn();
  const utils = render(
    <MarkdownEditor nodeKey="n1" noteTitle="My note" value={value} onChange={onChange} nodes={[]} workspaceTags={[]}
      onMediaInsert={vi.fn(async () => null)} />,
  );
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  // Where the editor stands on the page, which a release is judged against; nothing else is faked, so that the editor
  // goes on estimating its own line heights.
  vi.spyOn(view.dom, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
  const text = () => view.state.doc.toString();
  /** Window y of the top of the line holding `words`, as the note stands now. */
  const topOf = (words: string) => view.documentTop + view.lineBlockAt(text().indexOf(words)).top;
  const end = () => view.documentTop + view.lineBlockAt(view.state.doc.length).bottom;
  const slotAt = () => view.state.field(blockSlot)?.at ?? null;
  const slotDom = () => utils.container.querySelector<HTMLElement>(".cm-block-slot");
  /** Press on the block holding `words`, as the handle does. */
  const press = (words: string) => {
    const done = vi.fn();
    const from = { clientX: 10, clientY: topOf(words) + 1 };
    let cancel: (() => void) | null = null;
    act(() => { cancel = dragBlock(view, text().indexOf(words), from, done); });
    return { done, cancel: () => act(() => { cancel!(); }) };
  };
  // jsdom has no PointerEvent: a MouseEvent carries the coordinates.
  const pointer = (type: string, y: number, x: number) => act(() => { document.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })); });
  const move = (y: number, x = 40) => pointer("pointermove", y, x);
  const release = (y: number, x = 40) => pointer("pointerup", y, x);
  return { ...utils, view, text, topOf, end, slotAt, slotDom, press, move, release, onChange };
}

const THREE = "alpha\n\nbravo\n\ncharlie";

describe("the room a drag opens", () => {
  it("stands where the block would land, shows it, and changes nothing until release", () => {
    const s = setup(THREE);
    s.press("alpha");
    s.move(s.end());
    expect(s.slotAt()).toBe(THREE.length);
    expect(s.slotDom()!.textContent).toContain("alpha");
    expect(s.text()).toBe(THREE);
    expect(s.onChange).not.toHaveBeenCalled();
    expect(undoDepth(s.view.state)).toBe(0);
    s.release(s.end());
    expect(s.text()).toBe("bravo\n\ncharlie\n\nalpha");
    expect(s.slotDom()).toBeNull();
    act(() => { undo(s.view); });
    expect(s.text()).toBe(THREE);
  });

  /** Heights of the open room: all of it, the part above what is shown, and what is shown. */
  const room = (s: ReturnType<typeof setup>) => {
    const el = s.slotDom()!;
    return { total: parseFloat(el.style.height), above: parseFloat(el.style.paddingTop || "0"), shown: parseFloat((el.firstElementChild as HTMLElement).style.height) };
  };

  it("leaves the blank line under it that will part the dropped block from the next", () => {
    const s = setup(THREE);
    const line = s.view.defaultLineHeight;
    const charlie = s.topOf("charlie");
    s.press("alpha");
    s.move(charlie);
    expect(room(s).total).toBe(room(s).above + room(s).shown + line);
    expect(room(s).above).toBe(0);
    s.move(s.end() + 100);
    expect(room(s).total).toBe(room(s).above + room(s).shown);
    expect(room(s).above).toBe(line);
  });

  it("leaves none between list items that have none", () => {
    const s = setup("- one\n- two\n- three");
    const three = s.topOf("- three");
    s.press("- one");
    s.move(three);
    expect(room(s).total).toBe(room(s).shown);
  });

  it("does not open over the block's own place", () => {
    const s = setup(THREE);
    const own = s.topOf("bravo");
    s.press("bravo");
    s.move(own + 6);
    expect(s.slotAt()).toBeNull();
    expect(s.slotDom()).toBeNull();
    s.release(own + 6);
    expect(s.text()).toBe(THREE);
  });

  it("changes place at most once while the pointer rests between two places", () => {
    const s = setup("alpha\n\nbravo\n\ncharlie\n\ndelta\n\necho");
    const between = (s.topOf("charlie") + s.topOf("delta")) / 2;
    s.press("alpha");
    const seen: Array<number | null> = [s.slotAt()];
    for (let i = 0; i < 60; i++) {
      s.move(between);
      if (seen[seen.length - 1] !== s.slotAt()) seen.push(s.slotAt());
    }
    expect(seen.length).toBeLessThanOrEqual(2);
  });

  it("stays while the pointer is inside it, and reads the line seen under the pointer below it", () => {
    const s = setup("alpha\n\nbravo\n\ncharlie\n\ndelta\n\necho\n\nfoxtrot");
    const [charlie, echo] = [s.topOf("charlie"), s.topOf("echo")];
    s.press("alpha");
    s.move(charlie);
    const room = s.slotAt();
    expect(room).toBe(s.text().indexOf("charlie"));
    const height = parseFloat(s.slotDom()!.style.height);
    s.move(charlie + height - 1);
    expect(s.slotAt()).toBe(room);
    // Where echo is seen now: the room above it has pushed it down.
    s.move(echo + height);
    expect(s.slotAt()).toBe(s.text().indexOf("echo"));
  });

  it.each([
    ["Esc (the handle's cancel)", (_: ReturnType<typeof setup>, d: { cancel: () => void }) => d.cancel()],
    ["the window losing focus", () => { act(() => { fireEvent.blur(window); }); }],
    ["a release outside the note", (s: ReturnType<typeof setup>) => s.release(s.end(), 2000)],
  ])("is gone without a trace after %s", (_, giveUp) => {
    const s = setup(THREE);
    const drag = s.press("alpha");
    s.move(s.end());
    expect(s.slotDom()).not.toBeNull();
    giveUp(s, drag);
    expect(s.slotDom()).toBeNull();
    expect(document.body.classList.contains("cm-block-dragging")).toBe(false);
    s.move(s.end());
    s.release(s.end());
    expect(s.text()).toBe(THREE);
    expect(s.onChange).not.toHaveBeenCalled();
  });

  it("closes while the pointer is outside, and opens again when it comes back", () => {
    const s = setup(THREE);
    s.press("alpha");
    s.move(s.end());
    s.move(s.end(), 2000);
    expect(s.slotAt()).toBeNull();
    s.move(s.end());
    expect(s.slotAt()).toBe(THREE.length);
  });

  it("stays through someone else's edit elsewhere, and drops the same block", async () => {
    const s = setup(THREE);
    s.press("alpha");
    // Taken before anything is awaited: jsdom's first measure flattens every line.
    const bottom = s.end() + 100;
    s.move(bottom);
    await act(async () => { s.view.dispatch({ changes: { from: s.text().indexOf("bravo"), insert: "theirs " } }); });
    expect(s.slotAt()).toBe(s.view.state.doc.length);
    s.release(bottom);
    expect(s.text()).toBe("theirs bravo\n\ncharlie\n\nalpha");
  });

  it("is given up when someone else edits the dragged block", async () => {
    const s = setup(THREE);
    s.press("alpha");
    // Taken before anything is awaited: jsdom's first measure flattens every line.
    const bottom = s.end() + 100;
    s.move(bottom);
    await act(async () => { s.view.dispatch({ changes: { from: 5, insert: " theirs" } }); });
    expect(s.slotDom()).toBeNull();
    s.release(s.end());
    expect(s.text()).toBe("alpha theirs\n\nbravo\n\ncharlie");
  });

  it("cannot start while an input method is composing", () => {
    const s = setup(THREE);
    Object.defineProperty(s.view, "composing", { get: () => true });
    let cancel: unknown = "unset";
    act(() => { cancel = dragBlock(s.view, 0, { clientX: 0, clientY: 0 }, vi.fn()); });
    expect(cancel).toBeNull();
  });
});

describe("what each kind of block shows and where it lands", () => {
  const drop = (md: string, words: string) => {
    const s = setup(md);
    s.press(words);
    s.move(s.end());
    const shown = s.slotDom()!.textContent!;
    s.release(s.end());
    return { s, shown };
  };

  it("a list item", () => {
    const { s, shown } = drop("- one\n- two\n- three", "one");
    expect(shown).toContain("one");
    expect(s.text()).toBe("- two\n- three\n- one");
  });

  it("a table, as it is drawn (its cells are drawn late: the screens script looks at them)", () => {
    const { s } = drop("| fruit |\n| - |\n| fig |\n\nafter", "| fruit");
    expect(s.text()).toBe("after\n\n| fruit |\n| - |\n| fig |");
  });

  it("a picture, as a copy of the one on screen", () => {
    const s = setup("![p](/api/media/x.png)\n\nafter");
    s.press("![p]");
    s.move(s.end());
    expect(s.slotDom()!.querySelector("img")?.getAttribute("src")).toBe(s.container.querySelector(".cm-content .cm-embed:not(.cm-block-slot *) img")?.getAttribute("src"));
    s.release(s.end());
    expect(s.text()).toBe("after\n\n![p](/api/media/x.png)");
  });

  it("a long section: its title and how much follows, a few lines tall", () => {
    const section = `# Long\n\n${Array.from({ length: 13 }, (_, i) => `para ${i}`).join("\n\n")}`;
    const s = setup(`${section}\n\n# Next\n\nlast`);
    s.press("# Long");
    s.move(s.end());
    expect(s.slotDom()!.textContent).toBe("Long+13 more paragraphs");
    expect(parseFloat(s.slotDom()!.style.height)).toBeLessThan(80);
  });

  it("a long quote that starts with a picture: named by its words, never by the picture's address", () => {
    // Tall enough to be named, short enough for jsdom to draw the room after it.
    const s = setup(`> ![](/api/media/abc.png)\n${"> more\n".repeat(16)}\nafter`);
    s.press("> ![]");
    s.move(s.end());
    expect(s.slotDom()!.querySelector(".cm-block-slot-title")!.textContent).toBe("more");
  });

  it("a folded section", () => {
    const s = setup("# A\na text\n\n# B\nb text");
    act(() => { toggleHeadingFold(s.view, 0); });
    s.press("# A");
    s.move(s.end());
    expect(s.slotDom()!.textContent).toContain("A");
    s.release(s.end());
    expect(s.text()).toBe("# B\nb text\n\n# A\na text");
  });

  // A release before the pointer has rested: the place is picked where it is let go, and only one that works.
  it("in a long note, a release before the pointer rests lands where it is let go, never where it may not go", () => {
    const text = `# A\n\na body\n\n# B\n\n${"b ".repeat(4500)}\n\n# C\n\nc body`;
    const s = setup(text);
    const [b, inC] = [s.topOf("# B"), s.topOf("c body")];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      s.press("# A");
      s.move(inC + 100);
      act(() => { vi.advanceTimersByTime(100); });
      expect(s.slotAt()).toBe(s.view.state.doc.length);
      // Inside C's words, not a place for a section: the nearest heading takes it.
      s.release(inC);
      expect(s.text().indexOf("# A")).toBeGreaterThan(s.text().indexOf("# B"));
      expect(s.text()).toMatch(/(^|\n\n)# A\n\na body(\n\n# C|$)/);
      expect(b).toBeLessThan(inC);
    } finally { vi.useRealTimers(); }
  });

  // Items that differ, so that every place has to be checked against a fresh reading of the note.
  it("keeps up in a note of ten thousand lines: nothing is read while the pointer moves, only where it rests", () => {
    // Ten thousand lines, and still short enough to have blocks at all (BLOCK_PARSE_MAX).
    const s = setup(`${Array.from({ length: 4400 }, (_, i) => `- ${i.toString(36)}`).join("\n\n")}${"\n".repeat(1201)}`);
    expect(s.view.state.doc.lines).toBe(10_000);
    expect(s.text().length).toBeLessThan(BLOCK_PARSE_MAX);
    const first = s.topOf("- 0");
    const further = s.topOf("- k");
    // Only the rest timer: jsdom runs no frames here, or the editor would measure every line as flat.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const drag = s.press("- 0");
      expect(drag).toBeDefined();
      s.move(first + 40);
      expect(document.body.classList.contains("cm-block-dragging")).toBe(true);
      const times: number[] = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        s.move(first + 40 + i * 9);
        times.push(performance.now() - start);
      }
      expect(Math.max(...times)).toBeLessThan(16);
      s.move(further);
      expect(s.slotAt()).toBeNull();
      act(() => { vi.advanceTimersByTime(100); });
      expect(s.slotAt()).toBe(s.text().indexOf("- k"));
      s.release(further);
      expect(s.text().indexOf("- 0\n")).toBeGreaterThan(s.text().indexOf("- j\n"));
    } finally { vi.useRealTimers(); }
  }, 30_000);
});
