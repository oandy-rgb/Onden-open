// What the recovery panel holds of a refused save: the person's words (not ids), one entry per problem and never one that
// hides text another still needs, and the reload gate's question "is this text somewhere that survives a reload?".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rows: Array<Record<string, unknown>> = [];
let nextId = 1;
vi.mock("../lib/localDb", async (original) => ({
  ...(await original()),
  getRejectedWrites: async () => rows.map((row) => ({ ...row })),
  storeRejectedWrite: async (write: Record<string, unknown>, rejection: string) => {
    const row = { ...write, id: nextId++, rejection };
    rows.push(row);
    return { ...row };
  },
  dismissRejectedWrite: async (gone: { id: number }) => { rows.splice(rows.findIndex((row) => row.id === gone.id), 1); },
}));

import { bindAccountStorage } from "../lib/accountStorage";
import { getRecoveryWrites, preserveDirectRejection, recoveryHolding, refreshRecoveryWrites, removeRecoveryWrite } from "../lib/data/writeRecovery";
import { PREFS, getPref } from "../lib/prefs";

const NOTE = "11111111-1111-4111-8111-111111111111";
const INK = `/api/nodes/${NOTE}/attributes/ink_data`;
let account = 0;

beforeEach(async () => {
  localStorage.clear();
  rows.length = 0;
  bindAccountStorage(`u${++account}`, "");
  await refreshRecoveryWrites();
});

// Entries live in the module for the page's life: each test starts with none.
afterEach(async () => {
  vi.restoreAllMocks();
  for (const write of [...getRecoveryWrites()]) await removeRecoveryWrite(write.id);
});

let key = 0;
const refuse = (method: "POST" | "PATCH" | "PUT", path: string, fields: unknown, reason = "Denied") =>
  preserveDirectRejection({ method, path, body: typeof fields === "string" ? fields : JSON.stringify(fields), idemKey: `k${++key}` }, reason);
const save = (markdown: string, extra: Record<string, unknown> = {}) => refuse("PATCH", `/api/nodes/${NOTE}`, { markdown, ...extra });
const texts = () => getRecoveryWrites().map((write) => write.text);

describe("what a recovery entry shows", () => {
  it("the typed title and text once each, never the ids beside them", async () => {
    await refuse("POST", "/api/nodes", { id: NOTE, title: "  Groceries ", markdown: "  # body\nmilk  " });
    expect(texts()).toEqual(["Groceries\n# body\nmilk"]);
  });

  it("a title the text already starts with is not repeated", async () => {
    await save("Groceries\nmilk", { title: "Groceries" });
    expect(texts()).toEqual(["Groceries\nmilk"]);
  });

  it("a name, a cell value or plain text counts as words", async () => {
    await refuse("PATCH", "/api/tags/t1", { name: "Course" });
    await refuse("PUT", `/api/nodes/${NOTE}/attributes/due`, { value: "friday" });
    await refuse("POST", "/api/other", "just words\n");
    expect(texts()).toEqual(["Course", "friday", "just words"]);
  });

  it("a request with nothing typed in it leaves no entry", async () => {
    await refuse("POST", `/api/nodes/${NOTE}/duplicate`, { id: "x" });
    await refuse("PATCH", `/api/nodes/${NOTE}`, ["not fields"]);
    await refuse("PATCH", `/api/nodes/${NOTE}`, { markdown: "   " });
    await refuse("POST", "/api/nodes", "  ");
    expect(getRecoveryWrites()).toEqual([]);
  });
});

describe("one entry per problem, never hiding words", () => {
  it("typing on after a refusal leaves one entry with the longer text", async () => {
    await save("one\ntwo");
    await save("one\ntwo\nthree");
    expect(texts()).toEqual(["one\ntwo\nthree"]);
  });

  it("a shorter later text does not hide lines the earlier one still holds", async () => {
    await save("one\ntwo\nthree");
    await save("one\ntwo");
    expect(texts()).toEqual(["one\ntwo\nthree", "one\ntwo"]);
  });

  it("refused for another reason, or as a new note, stays its own entry", async () => {
    await save("one");
    await refuse("PATCH", `/api/nodes/${NOTE}`, { markdown: "one\ntwo" }, "Too long");
    await refuse("POST", "/api/nodes", { title: "a" });
    await refuse("POST", "/api/nodes", { title: "b" });
    expect(texts()).toEqual(["one", "one\ntwo", "a", "b"]);
  });

  it("the latest value of one field replaces the earlier", async () => {
    await refuse("PUT", `/api/nodes/${NOTE}/attributes/due`, { value: "monday" });
    await refuse("PUT", `/api/nodes/${NOTE}/attributes/due`, { value: "friday" });
    await refuse("PUT", `/api/nodes/${NOTE}/attributes/place`, { value: "home" });
    expect(texts()).toEqual(["friday", "home"]);
  });

  const drawing = (...strokes: Array<[string, number]>) => JSON.stringify({ strokes: strokes.map(([id, x]) => ({ id, x })) });
  const draw = (value: string) => refuse("PUT", INK, { value });

  it("a later drawing replaces the earlier only when it still holds every stroke as it was", async () => {
    await draw(drawing(["a", 1]));
    await draw(drawing(["a", 1], ["b", 2]));
    expect(getRecoveryWrites()).toHaveLength(1);
    await draw(drawing(["b", 2]));          // "a" is gone here: the earlier one is the only copy of it
    expect(getRecoveryWrites()).toHaveLength(2);
    await draw(drawing(["b", 9]));          // "b" moved: the earlier one is the only copy of where it was
    expect(getRecoveryWrites()).toHaveLength(3);
  });

  it("a drawing this build cannot read item by item is replaced only by the very same one", async () => {
    await draw("not a drawing");
    await draw("another");
    expect(getRecoveryWrites()).toHaveLength(2);
  });
});

describe("is this text safe to reload over?", () => {
  it("yes when an entry holds exactly it, for that note, and will still be there", async () => {
    await save("words", { title: "T" });
    expect(recoveryHolding(NOTE, { markdown: "words", title: "T" })).not.toBeNull();
    expect(recoveryHolding(NOTE, { markdown: "words" })).not.toBeNull();
  });

  it("no for another note, other text or another title", async () => {
    await save("words", { title: "T" });
    expect(recoveryHolding("22222222-2222-4222-8222-222222222222", { markdown: "words" })).toBeNull();
    expect(recoveryHolding(NOTE, { markdown: "words and more" })).toBeNull();
    expect(recoveryHolding(NOTE, { markdown: "words", title: "Renamed" })).toBeNull();
  });

  it("an entry that carries no title holds any title", async () => {
    await save("words");
    expect(recoveryHolding(NOTE, { markdown: "words", title: "anything" })).not.toBeNull();
  });

  it("no while neither this browser's storage nor the database took it", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    const failing = vi.fn(async () => { throw new Error("no database"); });
    const localDb = await import("../lib/localDb");
    vi.spyOn(localDb, "storeRejectedWrite").mockImplementation(failing);
    await expect(save("only in memory")).rejects.toThrow();
    expect(texts()).toEqual(["only in memory"]);
    expect(recoveryHolding(NOTE, { markdown: "only in memory" })).toBeNull();
  });
});

describe("the same refusal again after a reload", () => {
  it("is kept once", async () => {
    await save("words");
    await save("words");
    expect(getRecoveryWrites()).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(getPref(PREFS.lostWrites)).toBeNull();
  });
});
