// Voice input in quick capture: each spoken word lands in the box once, what is
// typed meanwhile stays, and a box that was closed or sent hears nothing more.
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const sendOrQueue = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    const value = await sendOrQueue(r.method, r.path, r.body);
    return value === undefined ? { status: "queued" } : { status: "accepted", where: "server", value };
  },
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: async () => {},
  removeNode: async () => {},
}));

import QuickCapture from "../modules/capture/QuickCapture";
import { openQuickCapture } from "../modules/capture/openQuickCapture";
import { captureProps } from "./helpers/captureProps";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetAppState } from "../lib/appStore";
import { PREFS, removePref } from "../lib/prefs";

type Result = { 0: { transcript: string }; isFinal: boolean };
/** The browser's recogniser in continuous mode: `say` sends the whole list so far, as the real event does. */
class FakeRecognition {
  static last: FakeRecognition;
  continuous = false; interimResults = false; lang = "";
  onresult: ((e: { results: Result[] }) => void) | null = null;
  onerror: (() => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { FakeRecognition.last = this; }
  start() {}
  stop() {}
  abort() {}
  say(...parts: [string, "final" | "interim"][]) {
    act(() => { this.onresult?.({ results: parts.map(([transcript, kind]) => ({ 0: { transcript }, isFinal: kind === "final" })) }); });
  }
}

const textarea = () => screen.getByRole("textbox") as HTMLTextAreaElement;
async function record() {
  render(<QuickCapture {...captureProps({ online: true })} startOpen />);
  await userEvent.click(await screen.findByRole("button", { name: "Start voice input" }));
  return FakeRecognition.last;
}

beforeAll(() => { bindAccountStorage("user-1", "https://onden.example/"); });
beforeEach(() => {
  resetAppState();
  removePref(PREFS.quickCaptureDraft);
  sendOrQueue.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("QuickCapture voice input", () => {
  it("writes each finished sentence once, however often it is reported again", async () => {
    const mic = await record();
    mic.say(["早安", "interim"]);
    mic.say(["早安", "final"]);
    mic.say(["早安", "final"], ["開會", "interim"]);
    mic.say(["早安", "final"], ["開會", "final"]);
    mic.say(["早安", "final"], ["開會", "final"], ["散會", "interim"]);
    expect(textarea().value).toBe("早安 開會 散會"); // an AssertionError: scripts/mistakesRed.mjs counts no jest-dom matcher
  });

  it("keeps what is typed while speaking", async () => {
    const mic = await record();
    mic.say(["早", "interim"]);
    await userEvent.type(textarea(), "！記得");
    mic.say(["早安", "final"]);
    expect(textarea()).toHaveValue("早安！記得");
    mic.say(["早安", "final"], ["開會", "interim"]);
    expect(textarea()).toHaveValue("早安！記得 開會");
  });

  it("does not bring back words the person erased", async () => {
    const mic = await record();
    mic.say(["早安", "final"]);
    await userEvent.clear(textarea());
    mic.say(["早安", "final"], ["開會", "final"]);
    expect(textarea()).toHaveValue("開會");
  });

  // The box already holds the same characters as the unfinished words.
  it.each([
    ["erased", "我明天要開會", "我", "{Backspace}", "我們先吃飯", "我明天要開會 我們先吃飯"],
    ["changed", "我明天要開會", "我", "{Backspace}他", "我們先吃飯", "我明天要開會 他 我們先吃飯"],
    ["erased", "call them back", "the", "{Backspace>3}", "then lunch", "call them back then lunch"],
    ["changed", "call them back", "the", "{Backspace>3}a", "then lunch", "call them back a then lunch"],
  ])("leaves the rest of the box alone when unfinished words were %s (%s)", async (_what, typed, interim, keys, final, expected) => {
    const mic = await record();
    await userEvent.type(textarea(), typed);
    mic.say([interim, "interim"]);
    await userEvent.type(textarea(), keys);
    mic.say([final, "final"]);
    expect(textarea()).toHaveValue(expected);
  });

  // Typed beside the unfinished words, ending in their last character: the text
  // also reads as typed inside them.
  it.each([
    ["hello", " too", "hello there", "hello there too"],
    ["開會", "，先約小會", "開會時間", "開會時間，先約小會"],
  ])("writes %s once when what is typed after it ends the same way", async (interim, typed, final, expected) => {
    const mic = await record();
    mic.say([interim, "interim"]);
    await userEvent.type(textarea(), typed);
    mic.say([final, "final"]);
    expect(textarea()).toHaveValue(expected);
  });

  it("stops listening when the box is closed", async () => {
    const mic = await record();
    mic.say(["早安", "final"]);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    mic.say(["早安", "final"], ["關掉以後", "final"]);
    act(() => { openQuickCapture(); });
    expect(textarea()).toHaveValue("早安");
  });

  it("a result arriving after the send does not refill the box", async () => {
    const mic = await record();
    mic.say(["早安", "interim"]);
    // The mic button lets the last words still arrive; sending does not.
    await userEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(textarea()).toHaveValue(""));
    mic.say(["早安", "final"]);
    expect(textarea()).toHaveValue("");
  });
});
