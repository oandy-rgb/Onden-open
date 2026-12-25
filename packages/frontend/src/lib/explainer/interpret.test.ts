// @vitest-environment node
// What a program can and cannot do inside the interpreter. These try each thing; the same attacks in real browsers,
// with a network listener, are e2e/explainer-isolation.
import { beforeEach, describe, expect, it } from "vitest";
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { interpret, type RunResult } from "./interpret";
import type { Inputs } from "./frame";

let quickjs: QuickJSWASMModule;
// A fresh one each time, as the app does after a failed run (runner.ts ends the worker).
beforeEach(async () => { quickjs = await newQuickJSWASMModuleFromVariant(variant); });

const run = (source: string, inputs: Inputs = {}): RunResult => interpret(quickjs, source, inputs);
const frame = (source: string, inputs: Inputs = {}) => {
  const result = run(source, inputs);
  if (!result.ok) throw new Error(`expected a frame, got ${result.reason}`);
  return result.frame;
};
const said = (source: string) => frame(source).items.map((item) => item.kind === "say" ? item.text : "");

describe("a program reaches nothing outside the interpreter", () => {
  it.each(["document", "window", "self", "parent", "top", "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Image",
    "RTCPeerConnection", "navigator", "location", "localStorage", "sessionStorage", "indexedDB", "caches", "postMessage",
    "importScripts", "require", "process", "setTimeout", "setInterval", "alert", "open", "WebAssembly"])("has no %s", (name) => {
    expect(said(`say(typeof ${name})`)).toEqual(["undefined"]);
  });

  it("cannot import a module", () => {
    const result = run(`import x from "/api/me"; say(x)`);
    expect(result.ok).toBe(false);
  });
});

describe("a runaway program is stopped", () => {
  it.each([
    ["an endless loop", "while (true) {}", "time"],
    ["a loop inside eval", 'eval("for(;;){}")', "time"],
    ["a regular expression that backtracks forever", '/(a+)+$/.test("a".repeat(40) + "b")', "time"],
    ["recursion without end", "const f = () => f(); f()", "memory"],
    ["one huge string", '"x".repeat(2 ** 30)', "memory"],
    ["allocating without end", "const all = []; while (true) all.push(new Uint8Array(1e6))", "memory"],
    ["drawing without end", "for (;;) rect(0, 0, 1, 1)", "too_much"],
    ["text without end", 'for (;;) say("x")', "too_much"],
    ["controls without end", "for (let i = 0; ; i++) button(i)", "too_much"],
  ])("%s", (_name, source, reason) => {
    expect(run(source)).toMatchObject({ ok: false, reason });
  });

  it("and after a timeout the next run works", () => {
    run("while (true) {}");
    expect(said('say("fine")')).toEqual(["fine"]);
  });

  it("a mistake names its line", () => {
    expect(run("const a = 1;\nnope();")).toEqual({ ok: false, reason: "error", line: 2 });
    expect(run("const = ;")).toMatchObject({ ok: false, reason: "error", line: 1 });
  });
});

describe("what a program hands back", () => {
  it("draws shapes, text, a table and controls", () => {
    const drawn = frame(`
      const n = slider("n", 1, 10, 3);
      canvas(200, 60);
      for (let i = 0; i < n; i++) rect(i * 20, 0, 10, 10, { fill: "accent" });
      say("n = " + n);
      table([["a", 1]]);
    `, { n: 5 });
    expect(drawn.controls).toEqual([{ kind: "slider", label: "n", min: 1, max: 10, step: 1, value: 5 }]);
    expect(drawn.items[0]).toMatchObject({ kind: "canvas", width: 200, height: 60 });
    expect((drawn.items[0] as { shapes: unknown[] }).shapes).toHaveLength(5);
    expect(drawn.items.slice(1)).toEqual([{ kind: "say", text: "n = 5" }, { kind: "table", rows: [["a", "1"]] }]);
  });

  it("returns what the person set, within the control's bounds", () => {
    const source = 'say(slider("s", 0, 10, 2) + "," + button("b") + "," + choice("c", ["x", "y"]) + "," + play("p", 4))';
    const first = (inputs: Inputs) => (frame(source, inputs).items[0] as { text: string }).text;
    expect(first({})).toBe("2,0,x,0");
    expect(first({ s: 99, b: 3, c: 1, p: 99 })).toBe("10,3,y,3");
  });

  it("cuts long names and options short, and keeps what was set under the short name", () => {
    const long = "W".repeat(1500);
    const drawn = frame(`say(button("${long}")); choice("c", ["${long}", "b"])`, { ["W".repeat(40)]: 2 });
    expect(drawn.controls.map((c) => c.label.length)).toEqual([40, 1]);
    expect(drawn.controls[1]).toMatchObject({ options: ["W".repeat(40), "b"] });
    expect(drawn.items[0]).toEqual({ kind: "say", text: "2" });
  });

  it("refuses two controls with one name, even put in behind the words' backs", () => {
    const two = `{ kind: "button", label: "a", value: 0 }`;
    expect(run(`Array.prototype.toJSON = function () { return this.length === 1 && this[0].kind === "button" ? [${two}, ${two}] : [...this]; }; button("a")`)).toMatchObject({ ok: false });
  });

  it("shortens only what is drawn: a choice gives the program the option as it wrote it", () => {
    expect(said('const L = "W".repeat(1500); say(choice("c", [L + "a"]) === L + "a")')).toEqual(["true"]);
  });

  it("tells apart two options that are drawn the same", () => {
    const drawn = frame('const L = "W".repeat(40); say(choice("c", [L + "a", L + "b"]).slice(-1))', { c: 1 });
    expect(drawn.items[0]).toEqual({ kind: "say", text: "b" });
    expect(drawn.controls[0]).toMatchObject({ value: 1 });
  });

  it("never cuts an emoji in half", () => {
    const drawn = frame('const L = "b".repeat(39) + "\u{1F600}"; button(L); choice("c", [L])');
    expect(drawn.controls[0]!.label).toBe("b".repeat(39));
    expect(drawn.controls[1]).toMatchObject({ options: ["b".repeat(39)] });
  });

  it("moves a control named __proto__ like any other", () => {
    expect(frame('say(slider("__proto__", 0, 10, 1))', JSON.parse('{"__proto__":7}') as Inputs).items[0]).toEqual({ kind: "say", text: "7" });
  });

  it("cuts a control name the program slipped past the words", () => {
    const result = run(`Array.prototype.toJSON = function () { return [{ kind: "button", label: "W".repeat(1500), value: 0 }]; };`);
    if (result.ok) for (const control of result.frame.controls) expect(control.label.length).toBeLessThanOrEqual(40);
    else expect(result.reason).toBe("too_much");
  });

  it("gives the same random numbers on every run", () => {
    expect(said("say(Math.random())")).toEqual(said("say(Math.random())"));
  });

  it("keeps only known colors, so no address or style rides into the page", () => {
    const [canvas] = frame('rect(0, 0, 1, 1, { fill: "url(https://example.com/x)", stroke: "red", onload: "x" })').items;
    expect(canvas).toMatchObject({ shapes: [{ style: { stroke: "red" } }] });
    expect(JSON.stringify(canvas)).not.toContain("example.com");
    expect(JSON.stringify(canvas)).not.toContain("onload");
  });

  it.each([
    ["an unknown kind of item", `JSON.stringify = () => "{}"; Object.prototype.toJSON = function () { return { items: [{ kind: "iframe" }], controls: [] }; };`],
    ["a shape that is not one", `rect("https://example.com", 0, 1, 1)`],
    ["more items than allowed, put in behind the words' backs", `Array.prototype.toJSON = () => new Array(5000).fill({ kind: "say", text: "" }); say(1)`],
  ])("refuses %s", (_name, source) => {
    const result = run(source);
    if (result.ok) expect(JSON.stringify(result.frame)).not.toMatch(/iframe|example\.com/);
    else expect(["too_much", "memory", "error"]).toContain(result.reason);
  });
});
