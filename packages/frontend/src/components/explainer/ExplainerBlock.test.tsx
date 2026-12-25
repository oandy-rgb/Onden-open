// Every place a program could start, and the one that starts it: a press on Run. The thread is replaced by a spy, so
// "nothing ran" means no program was ever created.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunResult } from "../../lib/explainer";

const update = vi.fn();
const stop = vi.fn();
let answer: (result: RunResult) => void = () => {};
const createProgram = vi.fn((_source: string, onResult: (result: RunResult) => void) => { answer = onResult; return { update, stop }; });
vi.mock("../../lib/explainer", async (original) => ({ ...await original<object>(), createProgram: (...a: Parameters<typeof createProgram>) => createProgram(...a) }));

let switchedOn: string[] | undefined = [];
vi.mock("../../lib/appStore", async (original) => ({ ...await original<object>(), useModulesSwitchedOn: () => switchedOn }));

import "../../modules";
import MarkdownRenderer from "../MarkdownRenderer";
import { AiAnswer, NotePreview, ReaderArticle, ReviewCard } from "../markdownSurfaces";
import ExplainerBlock from ".";

const SOURCE = 'say("hello")';
const NOTE = "```explainer\n" + SOURCE + "\n```";
const drawn: RunResult = { ok: true, frame: { controls: [{ kind: "slider", label: "n", min: 0, max: 9, step: 1, value: 1 }], items: [{ kind: "say", text: "<img src=x onerror=1>" }] } };

beforeEach(() => { switchedOn = ["explainers"]; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const runButton = () => screen.findByRole("button", { name: "Run" });
/** The block is a lazy chunk: wait for the source to be on the page before saying what is not there. */
const shown = () => screen.findByText(SOURCE, { exact: false });

describe("where a program can be run", () => {
  it.each([
    ["the note's reading view", <NotePreview key="n" nodes={[]} runPrograms>{NOTE}</NotePreview>],
    ["an AI answer", <AiAnswer key="a" nodes={[]}>{NOTE}</AiAnswer>],
  ])("%s offers Run and runs nothing by itself", async (_name, surface) => {
    render(surface);
    fireEvent.click(await runButton());
    expect(createProgram).toHaveBeenCalledExactlyOnceWith(SOURCE, expect.any(Function));
    expect(update).toHaveBeenCalledExactlyOnceWith({});
  });

  it.each([
    ["the reading view", <NotePreview key="n" nodes={[]} runPrograms>{NOTE}</NotePreview>],
    ["an AI answer", <AiAnswer key="a" nodes={[]}>{NOTE}</AiAnswer>],
  ])("opening %s creates no program", async (_name, surface) => {
    render(surface);
    await runButton();
    expect(createProgram).not.toHaveBeenCalled();
  });

  it.each([
    ["at the top of the note", NOTE],
    ["inside a list and a quote", "- > ```explainer\n  > " + SOURCE + "\n  > ```"],
  ])("keeps running when the note list is read again, %s", async (_name, note) => {
    const surface = () => <NotePreview nodes={[]} runPrograms>{note}</NotePreview>;
    const { rerender } = render(surface());
    fireEvent.click(await runButton());
    act(() => answer(drawn));
    rerender(surface()); // a new array, as after a sync
    expect(screen.getByRole("slider", { name: "n" })).toBeTruthy();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([
    ["a preview or slide (NotePreview without runPrograms)", <NotePreview key="p" nodes={[]}>{NOTE}</NotePreview>],
    ["a review card", <ReviewCard key="r">{NOTE}</ReviewCard>],
    ["a feed article", <ReaderArticle key="f" resolveImage={(s) => s}>{NOTE}</ReaderArticle>],
    ["a canvas card", <MarkdownRenderer key="c" diagrams={false} steps={false}>{NOTE}</MarkdownRenderer>],
    ["the published site", <MarkdownRenderer key="s" profile="published">{NOTE}</MarkdownRenderer>],
    ["static output (export, RSS)", <MarkdownRenderer key="x" static>{NOTE}</MarkdownRenderer>],
  ])("%s shows the source as code, with no Run", async (_name, surface) => {
    const { container } = render(surface);
    await act(async () => {});
    expect(container.querySelector("pre code")?.textContent).toContain(SOURCE);
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("another note with the same program starts stopped: each block waits for its own Run", async () => {
    const surface = (id: string) => <NotePreview nodes={[]} from={{ id, space_id: null }} runPrograms>{NOTE}</NotePreview>;
    const { rerender } = render(surface("a"));
    fireEvent.click(await runButton());
    act(() => answer(drawn));
    rerender(surface("b"));
    expect(await runButton()).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(stop).toHaveBeenCalled();
    expect(createProgram).toHaveBeenCalledOnce();
  });

  it("starts stopped in another note even when the note list itself did not change", async () => {
    const nodes: never[] = []; // the same list: only `from` differs, so the renderer must notice that alone
    const surface = (id: string) => <NotePreview nodes={nodes} from={{ id, space_id: null }} runPrograms>{NOTE}</NotePreview>;
    const { rerender } = render(surface("a"));
    fireEvent.click(await runButton());
    act(() => answer(drawn));
    rerender(surface("b"));
    expect(screen.queryByRole("slider")).toBeNull();
    expect(stop).toHaveBeenCalled();
  });

  it("offers no Run on a program an answer has not finished writing", async () => {
    render(<AiAnswer nodes={[]}>{"```explainer\n" + SOURCE}</AiAnswer>);
    await shown();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it.each([["off", []], ["not known yet", undefined]])("with the feature %s, the two places show code too", async (_name, modules) => {
    switchedOn = modules as string[] | undefined;
    render(<><NotePreview nodes={[]} runPrograms>{NOTE}</NotePreview><AiAnswer nodes={[]}>{NOTE}</AiAnswer></>);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });
});

describe("the block", () => {
  it("shows its source before running, and the program's words as text after", async () => {
    const { container } = render(<ExplainerBlock source={SOURCE} />);
    await shown();
    fireEvent.click(await runButton());
    act(() => answer(drawn));
    expect(screen.getByText("<img src=x onerror=1>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show code" }));
    expect(container.querySelector("pre")?.textContent).toBe(SOURCE);
  });

  it("keeps the keyboard's place when Run, Stop or a failure replaces the buttons", () => {
    render(<ExplainerBlock source={SOURCE} />);
    const press = (name: string) => { const button = screen.getByRole("button", { name }); button.focus(); fireEvent.click(button); };
    const focused = () => document.activeElement?.textContent;
    press("Run");
    expect(focused()).toBe("Restart");
    act(() => answer(drawn));
    press("Stop");
    expect(focused()).toBe("Run");
    press("Run");
    screen.getByRole("button", { name: "Stop" }).focus();
    act(() => answer({ ok: false, reason: "time" }));
    expect(focused()).toBe("Run again");
  });

  it("sends a moved control, stops on Stop and when it leaves the page", async () => {
    const { unmount } = render(<ExplainerBlock source={SOURCE} />);
    fireEvent.click(await runButton());
    act(() => answer(drawn));
    fireEvent.change(screen.getByRole("slider", { name: "n" }), { target: { value: "4" } });
    expect(update).toHaveBeenLastCalledWith({ n: 4 });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledTimes(1);
    fireEvent.click(await runButton());
    unmount();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("an edited program waits for Run again", async () => {
    const { rerender } = render(<ExplainerBlock source={SOURCE} />);
    fireEvent.click(await runButton());
    rerender(<ExplainerBlock source="say(2)" />);
    expect(await runButton()).toBeTruthy();
    expect(createProgram).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
  });

  it("says why it stopped, keeps the source, and offers to run again", async () => {
    render(<ExplainerBlock source={SOURCE} />);
    fireEvent.click(await runButton());
    act(() => answer({ ok: false, reason: "time" }));
    expect(screen.getByRole("alert").textContent).toContain("too long");
    await shown();
    expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
  });

  it("does not offer to run a program over the size limit", () => {
    render(<ExplainerBlock source={"x".repeat(20_001)} />);
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("plays frame after frame and stops at the last", async () => {
    const at = (value: number): RunResult => ({ ok: true, frame: { items: [], controls: [{ kind: "play", label: "Go", frames: 3, value }] } });
    render(<ExplainerBlock source={SOURCE} />);
    fireEvent.click(await runButton());
    vi.useFakeTimers();
    act(() => answer(at(0)));
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    act(() => { vi.advanceTimersByTime(100); });
    expect(update).toHaveBeenLastCalledWith({ Go: 1 });
    act(() => answer(at(2)));
    act(() => { vi.advanceTimersByTime(500); });
    expect(update).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Go" })).toBeTruthy();
    vi.useRealTimers();
  });
});
