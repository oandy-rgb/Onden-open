// lib/data/typingRecord.ts against a server that takes deliveries by the rules of spine/typingMarks.ts `judgeTyping`: pages of one note type,
// reload, die, close and deliver in random order, answers get lost, and at the end every word that reached the device is in the note
// or with the person, and none is in the note twice. A longer search: TYPING_RECORD_ROUNDS=2000, TYPING_RECORD_SEED=<n>.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { AsyncLocalStorage } from "node:async_hooks";
import { ChangeSet } from "@codemirror/state";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedFrom } from "../../../../../scripts/lib/testSeed.mjs";
import { bindAccountStorage } from "../../lib/accountStorage";
import { judgeDelivery, writerOf, type TypingRefusal } from "../helpers/typingServer";
import { openTyping, strandedTyping, unsentTypingNotes, type TypingSend, type TypingSession } from "../../lib/data/typingRecord";

// The most earlier writers one delivery may name (64 in the product): small here, so that a note reopened a few times passes it, in
// the random orders too.
const AFTER_MAX = 8;
vi.mock("@onden/markdown/contract", async (original) => ({ ...await original<object>(), TYPING_AFTER_MAX: 8 }));

// (every page here is one module: which of them is frozen is asked by the page that runs)
vi.mock("../../lib/webLock", async (original) => ({ ...await original<object>(), tabLocksEnded: () => context.getStore()?.frozen ?? false }));

const ROUNDS = Number(process.env.TYPING_RECORD_ROUNDS) || 60;
const DAY = "2026-12-29";

// ── a browser: pages, their Web Locks and their listeners ───────────────────

type Page = { name: number; dead: boolean; frozen: boolean; hide: (() => void)[]; locks: Map<() => void, string>; typing: TypingSession };
const context = new AsyncLocalStorage<Page>();
const held = new Map<string, number>();
const inPage = <T>(page: Page, run: () => T): T => context.run(page, run);

const fakeLocks = {
  request(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const run = (typeof a === "function" ? a : b) as (lock: object) => unknown;
    const page = context.getStore();
    // a page that died is granted nothing more, and a frozen one asks for nothing (endTabLocks)
    if (page?.dead || page?.frozen) return new Promise(() => {});
    const exclusive = async () => {
      while (held.has(name)) await new Promise((r) => setTimeout(r, 0));
      held.set(name, page?.name ?? 0);
      let free!: () => void;
      const dead = new Promise<void>((r) => { free = () => { held.delete(name); r(); }; });
      page?.locks.set(free, name);
      try { return await Promise.race([Promise.resolve(run({ name })), dead]); } finally { free(); page?.locks.delete(free); }
    };
    return exclusive();
  },
  query: async () => ({ held: [...held.keys()].map((name) => ({ name })), pending: [] }),
};

let locksOn = true;
let refusingWrites = false;
/** The device refuses the next write only. */
let refuseOnce = false;
beforeAll(() => {
  Object.defineProperty(navigator, "locks", { configurable: true, get: () => (locksOn ? fakeLocks : undefined) });
  bindAccountStorage("u1", "https://example.test");
});

let pages: Page[] = [];
let names = 0;
beforeEach(() => {
  reset();
  // (the setup file takes every spy off after each test)
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
    const page = context.getStore();
    if (type === "pagehide" && page) page.hide.push(fn as () => void);
    else add(type, fn);
  });
});
function reset() {
  for (const page of pages) kill(page);
  pages = [];
  held.clear();
  localStorage.clear();
  locksOn = true;
  refusingWrites = false;
  refuseOnce = false;
  const real = new IDBFactory();
  // a page that died does no more writing
  vi.stubGlobal("indexedDB", { open: (name: string, version: number) => {
    if (context.getStore()?.dead) return {} as IDBOpenDBRequest;
    if (refuseOnce) refuseOnce = false;
    else if (!refusingWrites) return real.open(name, version);
    // the device takes nothing: the request fails as a full disk's would
    const request = { error: new DOMException("full", "QuotaExceededError") } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => request.onerror?.(new Event("error")));
    return request;
  } });
}

async function openPage(server: Server): Promise<Page> {
  const page = { name: ++names, dead: false, frozen: false, hide: [], locks: new Map<() => void, string>() } as unknown as Page;
  page.typing = await inPage(page, () => openTyping("note", { text: server.current, day: DAY }));
  pages.push(page);
  return page;
}
const hide = (page: Page) => inPage(page, () => page.hide.forEach((fn) => fn()));
function kill(page: Page) {
  page.dead = true;
  for (const free of page.locks.keys()) free();
  pages = pages.filter((p) => p !== page);
}
/** The page goes into the back/forward cache: it is not over, and what it still holds it keeps. The tab locks are let go for it
 *  (lib/webLock.ts endTabLocks); the lock that says an editor is there is this module's to let go. */
async function freeze(page: Page, leave = hide) {
  page.frozen = true;
  for (const [free, name] of page.locks) if (!name.startsWith("onden-typing-page:")) free();
  leave(page);
  pages = pages.filter((p) => p !== page);
  await new Promise((r) => setTimeout(r, 0));
  expect([...held].filter(([, holder]) => holder === page.name)).toEqual([]);
}

// ── the server ──────────────────────────────────────────────────────────────

const lines = (text: string) => text.split("\n").filter(Boolean);
/** Lines `incoming` added to `base` go in (once), lines it took out go. */
const merge = (base: string, incoming: string, current: string) => {
  const added = lines(incoming).filter((l) => !lines(base).includes(l) && !lines(current).includes(l));
  const removed = new Set(lines(base).filter((l) => !lines(incoming).includes(l)));
  return [...lines(current).filter((l) => !removed.has(l)), ...added].map((l) => `${l}\n`).join("");
};
type Answer = { kind: "saved"; markdown: string; typing_taken?: { writer: string; n: number }; day: string }
  | TypingRefusal;

class Server {
  current = "start\n";
  held = new Set([this.current]);
  marks = new Map<string, { n: number; followed?: boolean }>();
  /** A server that does not read `typing` and merges the whole text. */
  constructor(readonly old = false) {}

  take({ writer, markdown, typing }: TypingSend): Answer {
    const { record, after } = typing;
    // the server's limit (services/typingDelivery.ts): more is `typing_malformed`, and such a record never arrives
    expect(after.length).toBeLessThanOrEqual(AFTER_MAX);
    if (this.old) {
      this.save(merge(record.base, markdown, this.current), markdown);
      return { kind: "saved", markdown: this.current, day: DAY };
    }
    const read = judgeDelivery(this.marks, markdown, typing, (base) => this.held.has(base));
    if ("kind" in read) return read;
    this.save(merge(read.base, read.incoming, this.current));
    read.commit();
    return { kind: "saved", markdown: this.current, typing_taken: { writer, n: read.last }, day: DAY };
  }

  save(text: string, ...linked: string[]) {
    this.current = text;
    this.held.add(text);
    for (const other of linked) this.held.add(other);
  }
}

// ── what a page does ────────────────────────────────────────────────────────

let words = 0;
/** A new word on a line of its own, at a line of the page's text. */
function type(page: Page, at = 1): string {
  const word = `w${++words};`;
  const text = page.typing.text;
  const starts = [0, ...[...text.matchAll(/\n/g)].map((m) => m.index + 1)];
  const from = starts[Math.min(starts.length - 1, Math.floor(at * starts.length))]!;
  inPage(page, () => page.typing.record(ChangeSet.of({ from, insert: `${word}\n` }, text.length)));
  return word;
}
const settle = (page: Page) => inPage(page, () => page.typing.written());

/** One delivery. `between` happens while it is on its way. */
async function deliver(page: Page, server: Server, lost: { words: string }, { answered = true, between = async () => {} }: { answered?: boolean; between?: () => unknown } = {}): Promise<boolean> {
  return inPage(page, async () => {
    const send = await page.typing.toSend();
    if (!send) return false;
    await between();
    const answer = server.take(send);
    if (!answered) return true;
    if (answer.kind === "saved") { page.typing.taken(send, answer); return true; }
    const refusal = await page.typing.refused(send, { code: answer.kind, ...("waiting" in answer ? { waiting: answer.waiting } : {}) });
    if (refusal) {
      lost.words += refusal.lost.map((l) => l.text).join("");
      refusal.discard(server.current);
    }
    return true;
  });
}

/** Every page goes; the next one delivers what is left, until there is nothing. */
async function drain(server: Server, lost: { words: string }) {
  for (const page of [...pages]) { hide(page); await settle(page); kill(page); }
  const last = await openPage(server);
  for (let i = 0; await deliver(last, server, lost); i++) expect(i, "a record that can never be delivered").toBeLessThan(200);
  const stranded = await inPage(last, () => strandedTyping("note"));
  lost.words += stranded.lost.map((l) => l.text).join("");
}

// ── fixed orders ────────────────────────────────────────────────────────────

const count = (text: string, word: string) => text.split(word).length - 1;
const once = (server: Server, ...typed: string[]) => expect(typed.map((w) => count(server.current, w)), server.current).toEqual(typed.map(() => 1));

describe("the record of this device's typing", () => {
  const nothingLost = { words: "" };
  beforeEach(() => { nothingLost.words = ""; });

  it.each([true, false])("a page in the back/forward cache is gone: the next one shows what was typed right before, and nothing is written under it (its record on the device: %s)", async (written) => {
    const server = new Server();
    const first = await openPage(server);
    const settled = type(first, 0.5);
    if (written) await settle(first);
    const late = type(first, 0.5);
    await freeze(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(settled);
    expect(second.typing.text).toContain(late);
    // what the frozen page still had to do is not done: brought back, it is opened anew
    inPage(first, () => { type(first, 0.5); void first.typing.written(); });
    // (its words kept twice would be taken in twice, under two writers)
    hide(first);
    void inPage(first, () => first.typing.close());
    expect(Object.keys(localStorage).filter((key) => key.includes("onden.typing"))).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    await drain(server, nothingLost);
    once(server, settled, late);
    expect(nothingLost.words).toBe("");
    const last = await openPage(server);
    expect(await inPage(last, () => unsentTypingNotes())).toEqual([]);
  });

  it("gives a reloaded page the words not sent yet, and sends the earlier page's record first", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    kill(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(a);
    const b = type(second);
    const send = await inPage(second, () => second.typing.toSend());
    expect(send!.typing.after).toEqual([]);
    await deliver(second, server, nothingLost);
    const next = await inPage(second, () => second.typing.toSend());
    expect(next!.typing.after).toEqual([send!.writer]);
    await drain(server, nothingLost);
    once(server, a, b);
    expect(nothingLost.words).toBe("");
  });

  it("keeps what a leaving page had not written yet", async () => {
    const server = new Server();
    const first = await openPage(server);
    await settle(first);
    const a = type(first);
    hide(first);
    kill(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(a);
    await drain(server, nothingLost);
    once(server, a);
  });

  it("keeps words typed before the record was ever written", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    hide(first);
    kill(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(a);
    await drain(server, nothingLost);
    once(server, a);
  });

  it("keeps the words when the leaving handler runs twice while the first record is being written", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    hide(first);
    hide(first);
    kill(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(a);
    await drain(server, nothingLost);
    once(server, a);
  });

  it("keeps the words when the page goes while the editor is closing", async () => {
    const server = new Server();
    const first = await openPage(server);
    await settle(first);
    const a = type(first);
    void inPage(first, () => first.typing.close());
    kill(first);
    const second = await openPage(server);
    expect(second.typing.text).toContain(a);
    await drain(server, nothingLost);
    once(server, a);
  });

  it("shows the server's text once the earlier page's words are taken and nothing was typed since", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    kill(first);
    server.save(`${server.current}from elsewhere;\n`);
    const second = await openPage(server);
    await deliver(second, server, nothingLost);
    expect(second.typing.text).toBe(server.current);
    once(server, a, "from elsewhere;");
  });

  it("has nothing unsent once another page delivered the earlier page's words it was built on and nothing was typed here", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    kill(first);
    // two tabs both open on the gone page's words; the other one delivers them
    const reloaded = await openPage(server);
    const other = await openPage(server);
    expect(reloaded.typing.text).toContain(a);
    expect(reloaded.typing.unsent).toBe(true);
    await deliver(other, server, nothingLost);
    once(server, a);
    expect(await inPage(reloaded, () => reloaded.typing.toSend())).toBeNull();
    // (still true: the server's newer text would never be taken in by an idle editor)
    expect(reloaded.typing.unsent).toBe(false);
    // typed here after all: it goes on the earlier words, and arrives once
    const b = type(reloaded);
    expect(reloaded.typing.unsent).toBe(true);
    await drain(server, nothingLost);
    once(server, a, b);
    expect(nothingLost.words).toBe("");
  });

  it("gives up this editor's own record with the earlier one it was built on", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    kill(first);
    const second = await openPage(server);
    const send = (await inPage(second, () => second.typing.toSend()))!;
    const refusal = (await inPage(second, () => second.typing.refused(send, { code: "typing_unusable" })))!;
    expect(refusal.lost.map((l) => l.text).join("")).toContain(a);
    expect(inPage(second, () => refusal.discard(server.current))).toBe(server.current);
    expect(second.typing.text).toBe(server.current);
  });

  it("holds each word once after a lost answer, two reloads and more typing", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await deliver(first, server, nothingLost, { answered: false });
    kill(first);
    const second = await openPage(server);
    const b = type(second);
    await settle(second);
    kill(second);
    const third = await openPage(server);
    const c = type(third);
    await drain(server, nothingLost);
    once(server, a, b, c);
    expect(nothingLost.words).toBe("");
  });

  it("does not build on a page that is still there: both pages' words arrive once", async () => {
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    const second = await openPage(server);
    expect(second.typing.text).not.toContain(a);
    const b = type(second);
    await deliver(second, server, nothingLost);
    await deliver(second, server, nothingLost);
    const c = type(first);
    await deliver(first, server, nothingLost);
    await drain(server, nothingLost);
    once(server, a, b, c);
    expect(nothingLost.words).toBe("");
  });

  it("takes a new writer on the server's text once everything is taken, and keeps its writer while more was typed", async () => {
    const server = new Server();
    const page = await openPage(server);
    const a = type(page);
    let b = "";
    // typed while it was on its way, and settled into an edit of its own
    await deliver(page, server, nothingLost, { between: () => { b = type(page); return settle(page); } });
    const second = await inPage(page, () => page.typing.toSend());
    expect(second!.typing.record.edits.map(writerOf)).toEqual([second!.writer, second!.writer]);
    await deliver(page, server, nothingLost);
    const c = type(page);
    const third = await inPage(page, () => page.typing.toSend());
    expect(third!.writer).not.toBe(second!.writer);
    expect(third!.typing.record.base).toBe(server.current);
    await drain(server, nothingLost);
    once(server, a, b, c);
  });

  it("starts anew on what was sent when an older server answers without saying how far it got", async () => {
    const server = new Server(true);
    const page = await openPage(server);
    const a = type(page);
    let b = "";
    await deliver(page, server, nothingLost, { between: () => { b = type(page); } });
    const next = await inPage(page, () => page.typing.toSend());
    expect(next!.typing.record.base).toContain(a);
    expect(next!.typing.record.base).not.toContain(b);
    await deliver(page, server, nothingLost);
    once(server, a, b);
  });

  it("hands the words to the person when the server cannot use the record, and goes on under a new writer", async () => {
    const server = new Server();
    const page = await openPage(server);
    const a = type(page);
    const send = await inPage(page, () => page.typing.toSend());
    const refusal = (await inPage(page, () => page.typing.refused(send!, { code: "typing_unusable" })))!;
    expect(refusal.lost.map((l) => l.text).join("")).toContain(a);
    const more = type(page);
    expect(inPage(page, () => refusal.discard(server.current))).toBe(false);
    const again = (await inPage(page, () => page.typing.refused(send!, { code: "typing_unusable" })))!;
    expect(again.lost[0]!.text).toContain(more);
    expect(inPage(page, () => again.discard(server.current))).toBe(server.current);
    expect(page.typing.text).toBe(server.current);
    expect(await inPage(page, () => page.typing.toSend())).toBeNull();
  });

  it("waits one more time for an earlier record that is not here, then gives up", async () => {
    const server = new Server();
    const page = await openPage(server);
    type(page);
    const send = (await inPage(page, () => page.typing.toSend()))!;
    const refusal = { code: "typing_out_of_order" as const, waiting: ["gone-writer"] };
    expect(await inPage(page, () => page.typing.refused(send, refusal))).toBeNull();
    expect((await inPage(page, () => page.typing.refused(send, refusal)))!.lost).toHaveLength(1);
  });

  it("without Web Locks builds on no one, and gives the person what only the leaving page had", async () => {
    locksOn = false;
    const server = new Server();
    const first = await openPage(server);
    const a = type(first);
    await settle(first);
    const b = type(first);
    hide(first);
    first.dead = true;
    const second = await openPage(server);
    expect(second.typing.text).toBe(server.current);
    const stranded = await inPage(second, () => strandedTyping("note"));
    expect(stranded.lost.map((l) => l.text).join("")).toContain(b);
    stranded.kept();
    expect((await inPage(second, () => strandedTyping("note"))).lost).toEqual([]);
    await deliver(second, server, nothingLost);
    once(server, a);
  });
});

/** Every record on this device. */
const onDevice = () => new Promise<{ screen: string; page: string }[]>((resolve) => {
  const open = indexedDB.open("onden-typing", 1);
  open.onsuccess = () => {
    const read = open.result.transaction("records").objectStore("records").getAll();
    read.onsuccess = () => { open.result.close(); resolve(read.result); };
  };
});

describe("what the record still has to keep", () => {
  const nothingLost = { words: "" };
  beforeEach(() => { nothingLost.words = ""; });

  it("sends the words of a note reopened many times offline", async () => {
    const server = new Server();
    const typed: string[] = [];
    for (let i = 0; i < AFTER_MAX + 4; i++) {
      const page = await openPage(server);
      typed.push(type(page));
      await settle(page);
      kill(page);
    }
    await drain(server, nothingLost);
    once(server, ...typed);
    expect(nothingLost.words).toBe("");
  }, 30_000);

  it("puts an edit of a note with \\r\\n lines where the editor made it", async () => {
    const server = new Server();
    server.save("one\r\ntwo\r\nthree\r\n");
    const page = await openPage(server);
    // the editor reads \r\n as one line break, and counts its positions so
    const shown = () => page.typing.text.replace(/\r\n/g, "\n");
    const edit = (from: number, to: number, insert: string) => inPage(page, () => page.typing.record(ChangeSet.of({ from, to, insert }, shown().length)));
    edit(shown().indexOf("three"), shown().indexOf("three"), "w1;\n");
    edit(shown().indexOf("\ntwo"), shown().indexOf("\ntwo") + 1, "");
    expect(shown()).toBe("onetwo\nw1;\nthree\n");
    const send = (await inPage(page, () => page.typing.toSend()))!;
    expect(server.take(send).kind).toBe("saved");
    expect(send.markdown).toBe("onetwo\r\nw1;\nthree\r\n");
  });

  it("moves the changes of an editor behind the record one by one: nothing between them is typed again, and a letter taken back goes", async () => {
    // an earlier page typed at both ends, offline; the editor opened meanwhile on the server's text
    const server = new Server();
    server.save("one\ntwo\nthree\n");
    const first = await openPage(server);
    inPage(first, () => first.typing.typed("one\ntwo\nthree\n", "top\none\ntwo\nthree\n"));
    inPage(first, () => first.typing.typed("top\none\ntwo\nthree\n", "top\none\ntwo\nthree\nend\n"));
    await settle(first);
    kill(first);
    const page = await openPage(server);
    expect(page.typing.text).toBe("top\none\ntwo\nthree\nend\n");
    const steps = ["one\ntwo\nthree\n", "one\nㄋtwo\nthree\n", "one\nㄋㄧtwo\nthree\n", "one\n你two\nthree\n", "a one\n你two\nthree\n", "a one\n你two\nthree b\n"];
    inPage(page, () => steps.reduce((before, after) => { page.typing.typed(before, after); return after; }));
    for (const word of ["top", "one", "two", "three", "end", "你", "a ", " b"]) expect(count(page.typing.text, word), `${word} in ${page.typing.text}`).toBe(1);
    expect(page.typing.text).not.toMatch(/[ㄋㄧ]/);
    // several places at once (what was typed while a left room's words were handed over): the lines between them are not typed again
    const at = steps.at(-1)!;
    inPage(page, () => page.typing.typed(at, `P\n${at.replace("three b", "Q\nthree b")}R\n`));
    for (const word of ["P", "Q", "R", "one", "two", "three", "top", "end"]) expect(count(page.typing.text, word), `${word} in ${page.typing.text}`).toBe(1);
  });

  it("carries the way to the record's text from key to key: a letter taken back on a line that differs goes, and is not typed again", async () => {
    const server = new Server();
    const start = "ab\ncd\n";
    server.save(start);
    const first = await openPage(server);
    inPage(first, () => first.typing.typed(start, "2ab\ncd1\n"));
    await settle(first);
    kill(first);
    const page = await openPage(server);
    // (found by comparing with a difference taken anew at every key, which gives "cd1XZ")
    const steps = [start, "aXb\ncd\n", start, "abZ\ncd\n"];
    inPage(page, () => steps.reduce((before, after) => { page.typing.typed(before, after); return after; }));
    expect(page.typing.text).toBe("2ab\ncd1Z\n");
  });

  it("keeps a line typed on the older text a line of its own, next to what an earlier page left", async () => {
    const server = new Server();
    server.save("S1\nB1");
    const first = await openPage(server);
    inPage(first, () => first.typing.typed("S1\nB1", "B5\nS1"));
    await settle(first);
    kill(first);
    const page = await openPage(server);
    inPage(page, () => page.typing.typed("S1\nB1", "S1\nB8\nB1"));
    expect(page.typing.text).toBe("B5\nS1\nB8");
  });

  it("writes again by itself after the device refused a write", async () => {
    const server = new Server();
    const page = await openPage(server);
    await settle(page);
    refusingWrites = true;
    const a = type(page);
    await settle(page);
    expect(page.typing.onDevice).toBe(false);
    refusingWrites = false;
    await vi.waitFor(() => expect(page.typing.onDevice).toBe(true), { timeout: 4000 });
    kill(page);
    expect((await openPage(server)).typing.text).toContain(a);
  });

  it("keeps the words of an editor that closes while the device takes no writes", async () => {
    const server = new Server();
    const page = await openPage(server);
    await settle(page);
    refusingWrites = true;
    const a = type(page);
    await inPage(page, () => page.typing.close());
    refusingWrites = false;
    expect((await openPage(server)).typing.text).toContain(a);
  });

  it("keeps the earlier record until the one that replaces it is on the device", async () => {
    const server = new Server(true);
    const page = await openPage(server);
    type(page);
    const send = (await inPage(page, () => page.typing.toSend()))!;
    const b = type(page);
    await settle(page);
    const answer = server.take(send);
    // the write of the record that takes over is the one refused
    refuseOnce = true;
    if (answer.kind === "saved") inPage(page, () => page.typing.taken(send, answer));
    await inPage(page, () => new Promise((r) => setTimeout(r, 50)));
    kill(page);
    expect((await openPage(server)).typing.text).toContain(b);
  });

  it("records a tail once when the page taking it in goes before removing it", async () => {
    const server = new Server();
    const first = await openPage(server);
    await settle(first);
    const a = type(first);
    hide(first);
    kill(first);
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {});
    await openPage(server);
    remove.mockRestore();
    await openPage(server);
    // (a record taken in belongs to no page)
    expect((await onDevice()).filter((r) => r.page === "" && r.screen.includes(a))).toHaveLength(1);
    await drain(server, nothingLost);
    once(server, a);
  });

  it("does not bring back words deleted again while the device takes no writes", async () => {
    const server = new Server();
    const page = await openPage(server);
    await settle(page);
    refusingWrites = true;
    const a = type(page);
    hide(page);
    // (the person comes back to the tab and deletes it)
    const from = page.typing.text.indexOf(a);
    inPage(page, () => page.typing.record(ChangeSet.of({ from, to: from + a.length + 1 }, page.typing.text.length)));
    hide(page);
    kill(page);
    refusingWrites = false;
    expect((await openPage(server)).typing.text).not.toContain(a);
  });

  it("names the notes with typing not sent yet, without any of them being opened", async () => {
    const server = new Server();
    expect(await unsentTypingNotes()).toEqual([]);
    const written = await openPage(server);
    type(written);
    await settle(written);
    kill(written);
    expect(await unsentTypingNotes()).toEqual(["note"]);
    await drain(server, nothingLost);
    expect(await unsentTypingNotes()).toEqual([]);
    const leaving = await openPage(server);
    await settle(leaving);
    refusingWrites = true;
    type(leaving);
    hide(leaving);
    kill(leaving);
    refusingWrites = false;
    expect(await unsentTypingNotes()).toEqual(["note"]);
  });
});

// ── random orders ───────────────────────────────────────────────────────────

it("in any order of typing, reloading, dying, closing, two pages and lost answers, every word on the device arrives once", async () => {
  const seed = seedFrom("TYPING_RECORD_SEED");
  for (let round = 0; round < ROUNDS; round++) {
    reset();
    let state = (seed + round) >>> 0;
    const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
    const server = new Server();
    const lost = { words: "" };
    const typed: string[] = [];
    /** Words that reached the device or the server: these must not be lost. */
    const kept = new Set<string>();
    const keep = (text: string) => { for (const word of typed) if (text.includes(word)) kept.add(word); };
    const trace: string[] = [];
    // one leaving may call the handler twice: `pagehide` and `visibilitychange`
    const leave = (page: Page) => { hide(page); if (random() < 0.5) hide(page); };
    await openPage(server);
    for (let step = 0; step < 60; step++) {
      const page = pages[Math.floor(random() * pages.length)]!;
      const roll = random();
      const did = (what: string) => trace.push(`${page.name} ${what}`);
      if (roll < 0.35) { const word = type(page, random()); typed.push(word); did(`type ${word}`); }
      else if (roll < 0.45) { did("settle"); await settle(page); expect(page.typing.onDevice).toBe(true); keep(page.typing.text); }
      else if (roll < 0.65) {
        const answered = random() < 0.7;
        const settled = random() < 0.5;
        const between = random() < 0.4 ? async () => { typed.push(type(page, random())); if (settled) await settle(page); } : () => {};
        did(`deliver answered=${answered}`);
        await deliver(page, server, lost, { answered, between });
        keep(server.current);
      } else if (roll < 0.72) { did("hide"); await settle(page); keep(page.typing.text); leave(page); }
      else if (roll < 0.82) {
        // reload: the page leaves, sometimes with words only its leaving keeps
        did("reload");
        leave(page);
        await settle(page);
        keep(page.typing.text);
        kill(page);
        await openPage(server);
      } else if (roll < 0.86) {
        // sometimes before anything of this page's was waited for
        did("leave at once");
        if (random() < 0.5) await settle(page);
        typed.push(type(page, random()));
        leave(page);
        keep(page.typing.text);
        kill(page);
        await openPage(server);
      }
      else if (roll < 0.91) { did("die"); kill(page); await openPage(server); }
      else if (roll < 0.93) {
        did("into the back/forward cache");
        if (random() < 0.5) await settle(page);
        if (random() < 0.7) typed.push(type(page, random()));
        await freeze(page, leave);
        keep(page.typing.text);
        await openPage(server);
        // brought back, it is opened anew; until then its editor may still close
        if (random() < 0.3) void inPage(page, () => page.typing.close());
      }
      else if (roll < 0.96) {
        // the page may go before the closing editor has written what it typed
        const waits = random() < 0.5;
        did(`close waits=${waits}`);
        const closing = inPage(page, () => page.typing.close());
        if (waits) await closing; else void closing;
        keep(page.typing.text);
        kill(page);
        await openPage(server);
      }
      else if (pages.length < 3) { did("second tab"); await openPage(server); }
    }
    for (const page of pages) { await settle(page); keep(page.typing.text); }
    const where = `TYPING_RECORD_SEED=${seed + round} TYPING_RECORD_ROUNDS=1\n${trace.join("\n")}\nnote: ${server.current}\nwith the person: ${lost.words}`;
    // a page with nothing to send says so: otherwise its editor never takes the server's newer text in
    for (const page of pages) {
      const send = await inPage(page, () => page.typing.toSend());
      if (!send) expect(page.typing.unsent, `page ${page.name}: nothing to send, still unsent\n${where}`).toBe(false);
    }
    await drain(server, lost);
    expect(typed.filter((w) => count(server.current, w) > 1), where).toEqual([]);
    expect([...kept].filter((w) => count(server.current, w) === 0 && !lost.words.includes(w)), where).toEqual([]);
  }
}, 600_000);
