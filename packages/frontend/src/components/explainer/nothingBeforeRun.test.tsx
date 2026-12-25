// Until the reader presses Run, a program block starts no thread and asks the network for nothing, whatever its text says.
// The real runner is in place (ExplainerBlock.test.tsx replaces it), so every door a run or a request would use is watched.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/appStore", async (original) => ({ ...await original<object>(), useModulesSwitchedOn: () => ["explainers"] }));

import "../../modules";
import { AiAnswer, NotePreview } from "../markdownSurfaces";

const HOSTILE = [
  "```explainer",
  'fetch("https://example.com/a"); new WebSocket("wss://example.com"); import("https://example.com/b.js");',
  'label(0, 0, "<img src=https://example.com/c.png>");',
  "```",
].join("\n");

const threads = vi.fn();
class Thread { onmessage = null; onerror = null; constructor() { threads(); } postMessage() {} terminate() {} }
const doors = { fetch: vi.fn(async () => new Response("")), WebSocket: vi.fn(), EventSource: vi.fn(), XMLHttpRequest: vi.fn() };
const beacon = vi.fn();

beforeEach(() => {
  for (const [name, spy] of Object.entries(doors)) vi.stubGlobal(name, spy);
  vi.stubGlobal("Worker", Thread);
  Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe.each([
  ["the note's reading view, the reader's own note", <NotePreview key="n" nodes={[]} runPrograms>{HOSTILE}</NotePreview>],
  ["an AI answer", <AiAnswer key="a" nodes={[]}>{HOSTILE}</AiAnswer>],
])("%s before Run", (_name, surface) => {
  it("starts no thread and reaches no network", async () => {
    const { container } = render(surface);
    await screen.findByRole("button", { name: "Run" });
    await act(async () => {});
    for (const spy of [threads, ...Object.values(doors), beacon]) expect(spy).not.toHaveBeenCalled();
    expect(container.querySelector("img, iframe, script, [src], a[href]")).toBeNull();
    // The one door: the press starts the thread (and only that).
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(threads).toHaveBeenCalledTimes(1);
    expect(doors.fetch).not.toHaveBeenCalled();
  });
});
