// What a write over a stored note becomes (services/noteMerge mergeSave): the body stored, and what is kept beside it. Database-free: the three
// questions it asks the note's history (what was dragged, whether base may be named, whether a text is already a version) are answered here.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mergeSave } from "../services/noteMerge/index.js";
import { sha256Hex } from "../utils.js";

const history = vi.hoisted(() => ({ mayName: true, named: [] as unknown[][], known: new Set<string>(), asked: [] as unknown[][], dragsRead: 0 }));
vi.mock("../services/bodyLineage.js", async (original) => ({
  ...(await original<typeof import("../services/bodyLineage.js")>()),
  movesBetween: async () => { history.dragsRead++; return []; },
  mayNameBase: async (...args: unknown[]) => { history.named.push(args); return history.mayName; },
}));
vi.mock("../spine/noteVersions.js", async (original) => ({
  ...(await original<typeof import("../spine/noteVersions.js")>()),
  bodyTextNotInHistory: async (...args: unknown[]) => { history.asked.push(args); return !history.known.has(args[2] as string); },
}));
beforeEach(() => { history.mayName = true; history.named = []; history.known.clear(); history.asked = []; history.dragsRead = 0; });

const NOTE = { workspaceId: "w", id: "n" };
const BASE = "買牛奶。\n\n寫作業。\n\n倒垃圾。\n";
const milk = BASE.replace("買牛奶。", "買豆漿。");
const coffee = BASE.replace("買牛奶。", "買咖啡。");
const trash = BASE.replace("倒垃圾。", "倒回收。");
const both = milk.replace("倒垃圾。", "倒回收。");
const person = { by: "person", keep: undefined } as const;
const undo = { by: "person", keep: "current" } as const;
const run = { by: "run", keep: "current" } as const;
const nothing = { conflicts: [], moveNotes: [], unmerged: undefined, overNewer: false, bothChanged: false, namedBase: undefined, keepApart: null };

describe("a write the note did not change under", () => {
  it.each([
    ["no body sent: the note keeps its own", { base: undefined, sent: undefined, held: coffee }, { body: coffee }],
    ["no body sent, though the write names a base", { base: BASE, sent: undefined, held: coffee }, { body: coffee, namedBase: BASE }],
    ["no base told: the sent body is taken over whole", { base: undefined, sent: milk, held: coffee }, { body: milk }],
    ["the note still holds base", { base: BASE, sent: milk, held: BASE }, { body: milk, namedBase: BASE }],
    ["the note already holds what is sent: over a newer text, and nothing to merge", { base: BASE, sent: milk, held: milk }, { body: milk, namedBase: BASE, overNewer: true }],
  ])("%s", async (_name, texts, want) => {
    expect(await mergeSave(NOTE, texts, person)).toEqual({ ...nothing, ...want });
    expect(history.asked).toEqual([]);
    expect(history.dragsRead).toBe(0);
  });
});

describe("a person's save over a newer text", () => {
  it("keeps both changes; the text as sent is a version of its own", async () => {
    expect(await mergeSave(NOTE, { base: BASE, sent: milk, held: trash }, person)).toEqual({
      ...nothing, body: both, unmerged: milk, overNewer: true, bothChanged: true, namedBase: BASE, keepApart: { text: milk, kind: "updated" },
    });
    expect(history.asked).toEqual([["w", "n", sha256Hex(milk)]]);
  });

  it("does not keep it twice where the history holds it already", async () => {
    history.known.add(sha256Hex(milk));
    expect(await mergeSave(NOTE, { base: BASE, sent: milk, held: trash }, person)).toMatchObject({ body: both, unmerged: milk, keepApart: null });
  });

  it("base re-sent unchanged (a title-only save) stores what the note holds, and is no change of the writer's", async () => {
    expect(await mergeSave(NOTE, { base: BASE, sent: BASE, held: trash }, person)).toEqual({
      ...nothing, body: trash, unmerged: BASE, overNewer: true, namedBase: BASE,
    });
    expect(history.asked).toEqual([]);
  });

  it("the same paragraph changed twice: the sent one is stored, the note's is handed back, nothing is set aside", async () => {
    const saved = await mergeSave(NOTE, { base: BASE, sent: milk, held: coffee }, person);
    expect(saved).toMatchObject({ body: milk, unmerged: undefined, overNewer: true, bothChanged: true, namedBase: BASE, keepApart: null });
    expect(saved.conflicts.map((c) => c.current.trim())).toEqual(["買咖啡。"]);
  });
});

describe("an undo over a newer text", () => {
  it("keeps what the note held where both changed, and sets the text it was putting back aside", async () => {
    const saved = await mergeSave(NOTE, { base: BASE, sent: milk, held: coffee }, undo);
    expect(saved).toMatchObject({ body: coffee, unmerged: milk, bothChanged: true, keepApart: { text: milk, kind: "set_aside" } });
    expect(saved.conflicts.map((c) => c.current.trim())).toEqual(["買豆漿。"]);
  });

  it("with nothing in conflict there is nothing to set aside: its text is one history holds", async () => {
    expect(await mergeSave(NOTE, { base: BASE, sent: milk, held: trash }, undo)).toMatchObject({ body: both, conflicts: [], unmerged: milk, keepApart: null });
    expect(history.asked).toEqual([]);
  });

  it("an AI run's undo takes its change back without asking what was dragged, and is no person's change", async () => {
    expect(await mergeSave(NOTE, { base: milk, sent: BASE, held: both }, run)).toMatchObject({ body: trash, conflicts: [], overNewer: true, bothChanged: false });
    // the paragraphs changed order since: a person's save would ask the history who dragged them
    await mergeSave(NOTE, { base: milk, sent: BASE, held: "寫作業。\n\n買豆漿。\n\n倒垃圾。\n" }, run);
    expect(history.dragsRead).toBe(0);
  });
});

describe("a block the writer says it dragged", () => {
  const dragged = "寫作業。\n\n買牛奶。\n\n倒垃圾。\n";
  it("is read for a person's save, with what the note changed kept", async () => {
    expect(await mergeSave(NOTE, { base: BASE, sent: dragged, held: trash }, person)).toMatchObject({ body: dragged.replace("倒垃圾。", "倒回收。"), conflicts: [], bothChanged: true });
    expect(history.dragsRead).toBeGreaterThan(0);
  });
});

describe("the version a write names as its base", () => {
  const texts = { base: BASE, sent: milk, held: trash };
  const shown = (yes: boolean) => ({ ...person, sideBySide: vi.fn(async () => yes) });

  it("is dropped where the note shows two versions and the body stored does not carry base's lines", async () => {
    history.mayName = false;
    const write = shown(true);
    expect((await mergeSave(NOTE, texts, write)).namedBase).toBeUndefined();
    // asked with the text as sent and the text stored
    expect(history.named).toEqual([["n", BASE, milk, both]]);
  });

  it("is asked with the stored text for both where nothing was merged into it", async () => {
    history.mayName = false;
    expect((await mergeSave(NOTE, { base: BASE, sent: milk, held: coffee }, shown(true))).namedBase).toBeUndefined();
    expect(history.named).toEqual([["n", BASE, milk, milk]]);
  });

  it("stays where the stored body carries them, and where the note shows one text", async () => {
    expect((await mergeSave(NOTE, texts, shown(true))).namedBase).toBe(BASE);
    history.mayName = false;
    expect((await mergeSave(NOTE, texts, shown(false))).namedBase).toBe(BASE);
    expect((await mergeSave(NOTE, texts, person)).namedBase).toBe(BASE);
  });

  it.each([
    ["no body is sent", { base: BASE, sent: undefined, held: trash }],
    ["the body stored is base", { base: BASE, sent: BASE, held: BASE }],
    ["the note holds base", { base: BASE, sent: milk, held: BASE }],
  ])("is not questioned where %s", async (_name, asked) => {
    history.mayName = false;
    const write = shown(true);
    expect((await mergeSave(NOTE, asked, write)).namedBase).toBe(BASE);
    expect(write.sideBySide).not.toHaveBeenCalled();
  });

  it("is not questioned where the merge comes back to base itself: it carries all of it", async () => {
    history.mayName = false;
    // an AI run's undo takes a paragraph away, and the note holds it twice by now
    const one = "二。\n\n一。\n";
    const saved = await mergeSave(NOTE, { base: one, sent: "二。\n", held: "二。\n\n一。\n\n一。\n" }, { ...shown(true), ...run });
    expect([saved.body, saved.namedBase]).toEqual([one, one]);
  });

  it("is not questioned where the write tells none", async () => {
    const write = shown(true);
    expect((await mergeSave(NOTE, { base: undefined, sent: milk, held: trash }, write)).namedBase).toBeUndefined();
    expect(write.sideBySide).not.toHaveBeenCalled();
  });
});
