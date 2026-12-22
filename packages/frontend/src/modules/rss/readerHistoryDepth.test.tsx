// @vitest-environment jsdom
// In a side-by-side pane the reader's own actions (`go`) push an entry that says what it shows; a Back or Forward onto
// an entry only shows that. Real history, in both panes: no step shows the same screen twice, no step is dead, and an
// answer that arrives after the reader moved on shows nothing.
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, useRef, useState, type ReactNode } from "react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PaneReading, PaneSide, type ReadingPlace } from "../../hooks/usePageScrollRestore";
import { pushPageEntry, useUrlSync } from "../../hooks/useUrlLocation";
import { PROPS_RUNS } from "../../test/helpers/propsConfig";
import { applyUrlRight, setRight } from "../../lib/splitViewStore";
import { useReaderHistory, type ReaderEntry } from "./useReaderHistory";

const ARTICLE: ReaderEntry = { id: "i1" };
const OTHER: ReaderEntry = { id: "i2" };
const LINKED: ReaderEntry = { id: "i1", from: { id: "i1", title: "First" }, url: "https://feed.test/older" };

// Each pane has its own reading place; the shell hands the browser's steps to the one in use.
const places: Record<"left" | "right", ReadingPlace> = { left: {}, right: {} };
const right = { kind: "note", id: "r", tab: "content" } as const;
let active: "left" | "right" = "right";

/** What a screen costs: an article takes a request, a link page a second one. Answers are let out by the test. */
let waiting: Array<() => void> = [];
const answer = () => { const now = waiting; waiting = []; now.forEach((release) => release()); };
const answered = () => new Promise<void>((resolve) => waiting.push(resolve));
let manual = false;

function useReader() {
  const [shown, setShown] = useState<ReaderEntry | null>(null);
  const asking = useRef<{ n: number; entry: ReaderEntry | null }>({ n: 0, entry: null });
  const history = useReaderHistory(shown, () => asking.current.entry, async (entry) => {
    const n = asking.current.n + 1;
    asking.current = { n, entry };
    const latest = () => asking.current.n === n;
    if (manual) await answered();
    if (!latest()) return;
    if (entry?.url) {
      // The article, then the page over it, as the panel asks for them: each answer checked.
      setShown({ id: entry.id });
      if (manual) await answered();
      if (!latest()) return;
    }
    setShown(entry);
  });
  return { shown, history };
}
const readerIn = (which: "left" | "right") => renderHook(useReader, {
  wrapper: ({ children }: { children: ReactNode }) => createElement(PaneReading.Provider, { value: places[which] },
    createElement(PaneSide.Provider, { value: which === "left" ? "A" : "B" }, children)),
});

const popped = () => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
/** Press the browser's Back or Forward and wait for its popstate (or give up when there is no entry to go to). */
async function press(go: () => void): Promise<boolean> {
  let fired = false;
  const wait = popped().then(() => { fired = true; });
  await act(async () => {
    go();
    await Promise.race([wait, new Promise((resolve) => setTimeout(resolve, 100))]);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return fired;
}
const back = () => press(() => window.history.back());
const forward = () => press(() => window.history.forward());
const entries = () => (window.history.state as { ondenDepth?: number } | null)?.ondenDepth ?? 0;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

/** The reader of the pane in use open on the list, and the other pane's reader beside it; the shell listens. */
type Reader = ReturnType<typeof readerIn> & { other: ReturnType<typeof readerIn> };
const open = (): Reader => {
  // Two entries of this test's own: what an earlier test left behind neither lies below nor ahead of them.
  const url = `/?view=notes&node=n&lens=editor&right=note:r:content`;
  window.history.pushState(null, "", url);
  window.history.pushState(null, "", url);
  act(() => setRight(right));
  renderHook(() => useUrlSync("notes", "n", "editor", () => {}, () => {}, () => {}, null, () => {}, undefined, right, false,
    () => places[active].stepDetail?.("back") ?? false));
  const own = readerIn(active);
  if (!own.result.current) throw new Error("reader did not render");
  return Object.assign(own, { other: readerIn(active === "left" ? "right" : "left") });
};
const goTo = async (reader: ReturnType<typeof readerIn>, entry: ReaderEntry | null) => {
  act(() => reader.result.current.history.go(entry));
  await settle();
};

beforeEach(() => { manual = false; waiting = []; });
afterEach(() => { act(() => { setRight(null); applyUrlRight(null); }); delete places.left.stepDetail; delete places.right.stepDetail; });

describe.each(["left", "right"] as const)("the reader's history in the %s pane", (which) => {
  beforeEach(() => { active = which; });

  it("an article, then a link page: list steps back over both; Forward brings back the article, then the link page", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    await press(() => reader.result.current.history.list());
    expect(reader.result.current.shown).toBeNull();
    await forward();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await forward();
    expect(reader.result.current.shown).toEqual(LINKED);
    expect(await forward()).toBe(false);
  });

  it("Back from the link page shows the article, then the list", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    await back();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await back();
    expect(reader.result.current.shown).toBeNull();
    // The other pane's reader is not touched by any of it.
    expect(reader.other.result.current.shown).toBeNull();
  });

  it("Forward onto the link entry and Back at once: the list stays, and Forward still goes there", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    await back();
    await back();
    expect(reader.result.current.shown).toBeNull();
    manual = true;
    // The article's answer is not in yet when the Back comes.
    await forward();
    await back();
    answer();
    await settle();
    answer();
    await settle();
    expect(reader.result.current.shown).toBeNull();
    manual = false;
    const depth = entries();
    expect(await forward()).toBe(true);
    expect(reader.result.current.shown).toEqual(ARTICLE);
    expect(await forward()).toBe(true);
    expect(reader.result.current.shown).toEqual(LINKED);
    expect(entries()).toBe(depth + 2);
  });

  it("the link page's answer coming after the reader went back to the article shows nothing over it", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    await back();
    manual = true;
    await forward();
    answer();                     // the article is in; the link page is still being asked for
    await settle();
    await back();
    answer();
    await settle();
    expect(reader.result.current.shown).toEqual(ARTICLE);
  });

  it("quick opposite presses, each made as soon as the last step arrived, end on the entry the browser is on", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    const quick = (go: () => void) => act(async () => { const arrived = popped(); go(); await arrived; });
    await quick(() => window.history.back());
    await quick(() => window.history.forward());
    await quick(() => window.history.back());
    await quick(() => window.history.back());
    await settle();
    expect(reader.result.current.shown).toBeNull();
    await quick(() => window.history.forward());
    await quick(() => window.history.back());
    await quick(() => window.history.forward());
    await quick(() => window.history.forward());
    await settle();
    expect(reader.result.current.shown).toEqual(LINKED);
  });

  it("after a reload the link entry brings its screen back, adds no entry, and Back goes on from there", async () => {
    const first = open();
    await goTo(first, ARTICLE);
    await goTo(first, LINKED);
    const depth = entries();
    first.unmount();
    first.other.unmount();
    delete places[active].stepDetail;
    // The page loads again on the same entry: the reader's own state is gone, the entry's is not.
    const reader = readerIn(active);
    await settle();
    expect(reader.result.current.shown).toEqual(LINKED);
    expect(entries()).toBe(depth);
    await back();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await back();
    expect(reader.result.current.shown).toBeNull();
  });

  it("articles read one after another take one entry: a single Back returns to the list, and Forward to the last", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    const depth = entries();
    await goTo(reader, OTHER);
    await goTo(reader, { id: "i3" });
    expect(entries()).toBe(depth);
    await back();
    expect(reader.result.current.shown).toBeNull();
    expect(entries()).toBe(depth - 1);
    await forward();
    expect(reader.result.current.shown).toEqual({ id: "i3" });
    expect(reader.other.result.current.shown).toBeNull();
  });

  it("a page followed from an article is a level of its own; another page at that level rewrites its entry", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    const depth = entries();
    await goTo(reader, { ...LINKED, url: "https://feed.test/newer" });
    expect(entries()).toBe(depth);
    await back();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await back();
    expect(reader.result.current.shown).toBeNull();
  });

  it("an entry that says nothing about the reader (the other pane's navigation) leaves it where it is, both ways", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    act(() => pushPageEntry());
    act(() => pushPageEntry());
    await back();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await forward();
    expect(reader.result.current.shown).toEqual(ARTICLE);
  });

  it("an entry the other pane made: a Back still takes the pane in use up a level, and its Forward brings the article back", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader.other, OTHER);
    await back();
    expect(reader.result.current.shown).toBeNull();
    expect(reader.other.result.current.shown).toEqual(OTHER);
    await forward();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    expect(reader.other.result.current.shown).toEqual(OTHER);
  });

  it("a reload gives each pane its own screen", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader.other, OTHER);
    reader.unmount();
    reader.other.unmount();
    const again = readerIn(active);
    const other = readerIn(active === "left" ? "right" : "left");
    await settle();
    expect(again.result.current.shown).toEqual(ARTICLE);
    expect(other.result.current.shown).toEqual(OTHER);
  });

  it("「list」 with no entry behind rewrites the entry shown, so a reload comes back to the list", async () => {
    window.history.replaceState({ ondenReader: { [active === "left" ? "A" : "B"]: { screen: ARTICLE, listSteps: 1 } } }, "", `/?view=notes&node=n&lens=editor&right=note:r:content`);
    act(() => setRight(right));
    renderHook(() => useUrlSync("notes", "n", "editor", () => {}, () => {}, () => {}, null, () => {}, undefined, right, false,
      () => places[active].stepDetail?.("back") ?? false));
    const reader = readerIn(active);
    await settle();
    expect(reader.result.current.shown).toEqual(ARTICLE);
    await press(() => reader.result.current.history.list());
    expect(reader.result.current.shown).toBeNull();
    reader.unmount();
    const again = readerIn(active);
    await settle();
    expect(again.result.current.shown).toBeNull();
  });
  it("an article picked from the list while a link page is shown: 「list」 still goes to the list, and Back does not return to the article", async () => {
    const reader = open();
    await goTo(reader, ARTICLE);
    await goTo(reader, LINKED);
    await goTo(reader, OTHER);
    await press(() => reader.result.current.history.list());
    expect(reader.result.current.shown).toBeNull();
    expect(entries()).toBe(0);
    await back();
    expect(reader.result.current.shown).toBeNull();
  });

  it("any order of open / link / another article / Back / Forward / list: the screen is what the entry says, and 「list」 reaches the list", async () => {
    const side = which === "left" ? "A" : "B";
    const record = () => (window.history.state as { ondenReader?: Record<string, { screen: ReaderEntry | null }> } | null)?.ondenReader;
    const step = fc.record({ kind: fc.constantFrom("open", "link", "another", "back", "forward", "list"), id: fc.constantFrom("i1", "i2", "i3") });
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
      const reader = open();
      const shown = () => reader.result.current.shown;
      try {
        for (const { kind, id } of steps) {
          const now = shown();
          if (kind === "open" && !now) await goTo(reader, { id });
          else if (kind === "link" && now) await goTo(reader, { id: now.id, from: { id: now.id, title: now.id }, url: `https://feed.test/${id}` });
          else if (kind === "another" && now) await goTo(reader, { id });
          else if (kind === "back" && entries() > 0) await back();
          else if (kind === "forward") await forward();
          else if (kind === "list") await press(() => reader.result.current.history.list());
          else continue;
          if (record()) expect(shown()).toEqual(record()![side]?.screen ?? null);
        }
        await press(() => reader.result.current.history.list());
        expect(shown()).toBeNull();
      } finally { cleanup(); }
    }), { numRuns: Math.min(PROPS_RUNS, 12) });
  }, 60_000);
});
