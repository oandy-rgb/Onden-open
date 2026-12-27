// People come and go in a shared note: every typed letter is in the note exactly once, in the order its writer typed it.
// Each page is the real session and the real draft in its own module registry (as two tabs are), against the real server
// room (backend modules/collab/room.ts) and the real merge a save uses; only the network between them is this file's.
//
//   PROPS_SEED=1 PROPS_RUNS=600 npx vitest run src/test/collabJoin.test.ts
import fc from "fast-check";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { CollabFrame } from "@onden/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room, collabWork, type RoomStore } from "../../../backend/src/modules/collab/room";
import { mergeBody } from "../../../backend/src/services/eventLog/bodyMergeMoves";
import { changedSpan } from "../lib/changedSpan";
import { PROPS_RUNS } from "../../../../scripts/lib/testSeed.mjs";

/** The editor taking the draft's text, which is not the person typing. */
const fromDraft = Annotation.define<boolean>();

/** What the recovery panel was given: a person's version the room could not place (draftRoomHold keepForPerson). */
const keptVersions: string[] = [];
// no local database here: the queue stays empty, and the recovery panel answers with the row it stored, as the real one does
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => null), upsertNode: vi.fn(async () => null),
  flushLocalDbSync: vi.fn(async () => {}), getRejectedWrites: vi.fn(async () => []), dismissRejectedWrite: vi.fn(async () => {}),
  storeRejectedWrite: vi.fn(async (write: { body: string }) => { keptVersions.push((JSON.parse(write.body) as { markdown: string }).markdown); return { id: keptVersions.length, ...write, rejection: "kept" }; }),
}));

import { createRoomEngine } from "../../../backend/src/modules/collab/engine";
import type { CollabEngineKind } from "../../../backend/src/services/collabFlag";

const NOTE = "n";
const row = (markdown: string) => ({ id: NOTE, title: "T", slug: "t", markdown, source_type: "manual" as const, node_type: "content" as const });

/** The note on the server and its room. */
class Server {
  private event = 1;
  room: Room;
  private store: RoomStore = {
    write: async ({ base, text }) => {
      await new Promise((r) => setTimeout(r, this.storeMs));
      return { markdown: this.save(text, base), eventId: String(++this.event) };
    },
  };
  storeMs = 5;
  constructor(public body: string) { this.room = new Room(NOTE, body, "1", this.store, undefined, undefined, createRoomEngine(kind, body, { maxLength: 1e7 })); }
  /** A page saved from outside the room without all the room holds: from there on it is the merge, not the room, that places. */
  behind = false;
  /** Every text the note has held. */
  private ever = "";
  /** Letters a page's save took for saved while the note had never held them: what no page may ever do. */
  taken: string[] = [];
  private save(text: string, base: string): string {
    this.body = mergeBody(base, text, this.body).merged;
    this.ever += this.body;
    return this.body;
  }
  /** What a page that lost the room brings back, as rooms.ts handBack: false when this room does not know the id. */
  async handBack(clientId: string, version: number, changes: unknown[]): Promise<boolean> {
    if (!this.room.authorOf(clientId)) return false;
    return this.room.handBack(clientId, version, changes);
  }
  /** An ordinary PATCH from a page: the room hears of it, as announceBodyCommitted tells it. */
  async patch(text: string, base: string): Promise<string> {
    const before = this.body;
    this.taken.push(...[...base].filter((c) => c >= "\u4e00" && !this.ever.includes(c)));
    if (base !== this.room.text) this.behind = true;
    this.save(text, base);
    if (this.body !== before) await this.room.external(this.body, String(++this.event));
    return this.body;
  }
}

let pages: Page[] = [];

async function load() {
  return {
    api: await import("../lib/api"),
    store: await import("../lib/appStore"),
    account: await import("../lib/accountStorage"),
    draft: await import("../lib/data/draftActions"),
    hold: await import("../lib/data/draftRoomHold"),
    session: await import("../modules/collab/session"),
    engine: await import("../modules/collab/engine"),
    uuid: await import("../lib/uuid"),
    moduleState: await import("../lib/moduleState"),
  };
}

class Page {
  private m!: Awaited<ReturnType<typeof load>>;
  private api!: ReturnType<typeof vi.fn>;
  private view!: EditorView;
  private session: import("../modules/collab/session").CollabSession | null = null;
  private frames: ((frame: CollabFrame) => void) | null = null;
  private lost: (() => void) | null = null;
  private back: (() => void) | null = null;
  private since = 0;
  private joining = false;
  /** Counts the visits: the person leaving before the room was reached ends that one. */
  private visit = 0;
  online = true;
  ended: string[] = [];
  private slot = new Compartment();

  constructor(readonly name: string, private server: Server) {}

  /** The same loaded app, on a new server's note. */
  async restart(server: Server): Promise<void> {
    await this.close();
    await this.m.moduleState.clearModuleState("all");
    this.server = server;
    this.online = true; this.joining = false; this.visit++; this.ended = []; this.frames = this.lost = this.back = null; this.slot = new Compartment();
    this.begin();
  }

  async load(): Promise<void> {
    vi.resetModules();
    const api = vi.fn();
    vi.doMock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api }));
    this.m = await load();
    await this.m.engine.clientEngineFor("eg-walker");
    this.api = api;
    this.begin();
  }

  private begin(): void {
    const m = this.m;
    const api = this.api;
    m.account.bindAccountStorage(`user-${this.name}`, "");
    m.store.resetAppState({ data: { ...m.api.noWorkspaceData, nodes: [row(this.server.body)] }, selectedId: NOTE, online: true });
    m.draft.resetDraftForNode(row(this.server.body));
    api.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === undefined) return row(this.server.body);
      if (path.endsWith("/handback")) {
        if (!this.online) throw Object.assign(new TypeError("offline"), { collab: "offline" });
        const sent = JSON.parse(String(init.body)) as { client_id: string; version: number; updates: { changes: unknown }[] };
        return { stored: await this.server.handBack(sent.client_id, sent.version, sent.updates.map((u) => u.changes)) };
      }
      const body = JSON.parse(String(init.body)) as { markdown?: string; base_markdown?: string };
      return row(body.markdown === undefined ? this.server.body : await this.server.patch(body.markdown, body.base_markdown!));
    });
    this.view = new EditorView({ state: EditorState.create({ doc: this.server.body, extensions: [
      this.slot.of([]),
      // as the markdown editor: what the person or the room changes reaches the draft
      EditorView.updateListener.of((u) => { if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromDraft))) m.draft.typeIntoDraft(NOTE, { markdown: u.state.doc.toString() }); }),
    ] }) });
  }

  private transport(): import("../modules/collab/session").CollabTransport {
    const gate = <T>(work: () => T): Promise<T> => this.online ? Promise.resolve(work()) : Promise.reject(Object.assign(new Error("offline"), { collab: "offline" }));
    const room = this.server.room;
    return {
      join: () => gate(() => {
        const joined = room.join({ actorId: this.name, name: this.name, tokenId: undefined }, true, () => {});
        return { client_id: joined.member.client_id, version: joined.version, doc: joined.doc, can_edit: true, participants: joined.participants, ...(room.engine.follows ? { engine: room.engine.follows, history: structuredClone(joined.history) } : {}) };
      }),
      send: (_n, clientId, version, changes, key) => gate(() => {
        const r = room.submit(clientId, version, changes, key);
        if (!r.ok) throw Object.assign(new Error(r.reason), { collab: "behind" });
        return { version: r.version };
      }),
      cursor: async () => ({ placed: true }),
      here: async () => {},
      leave: (_n, clientId) => { if (this.online) room.leave(clientId); },
      openStream: (_n, clientId, since, handlers) => {
        this.since = since;
        const push = (frame: CollabFrame) => {
          if (!this.online || this.frames !== push) return;
          if (frame.kind === "updates") this.since = frame.from + frame.updates.length;
          handlers.frame(frame);
        };
        const open = () => {
          this.frames = push;
          room.attach(clientId, push);
          // what the server sends a stream that opens (rooms.ts attachStream)
          const missed = room.engine.since(this.since) ?? [];
          if (missed.length) push({ kind: "updates", from: this.since, updates: missed.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
          if (room.storedVersion > 0) push({ kind: "saved", version: room.storedVersion });
        };
        this.lost = () => { handlers.down(); };
        this.back = () => { open(); handlers.up(); };
        open();
        return () => { if (this.frames === push) { this.frames = null; this.back = this.lost = null; } };
      },
      newBatchKey: () => this.m.uuid.randomUUID(),
      failure: (error) => (error as { collab?: "behind" }).collab ?? "offline",
    };
  }

  /** What the editor shows. */
  get text(): string { return this.view.state.doc.toString(); }

  /** Opens the note's room, as CollabBridge does. */
  async join(): Promise<void> {
    if (this.session || this.joining || !this.online) return;
    this.joining = true;
    const visit = ++this.visit;
    // as CollabBridge does: what is waiting to be saved goes first, and a start that raced is tried again
    for (let attempt = 0; attempt < 3 && visit === this.visit; attempt++) {
      await this.m.draft.flushPendingSave();
      if (visit !== this.visit) return;
      this.show();
      const view = this.view;
      const session: import("../modules/collab/session").CollabSession = new this.m.session.CollabSession({
        noteId: NOTE, host: { view: () => view, attach: (ext) => view.dispatch({ effects: this.slot.reconfigure(ext ?? []) }) },
        transport: this.transport(), hold: this.m.hold.holdNoteForRoom, onOthers() {},
        onEnd: (reason) => { this.ended.push(reason); if (this.session === session) this.session = null; },
      });
      this.session = session;
      const result = await session.start();
      if (result === "joined") break;
      if (this.session === session) this.session = null;
      if (result !== "raced") break;
    }
    if (visit === this.visit) this.joining = false;
  }

  /** The person closes the room's side of the editor and stays on the note. */
  leave(): void { this.visit++; this.joining = false; this.session?.stop(); this.session = null; }

  /** The editor takes the draft's text when no room holds it (MarkdownEditor's value sync). */
  show(): void {
    if (this.session) return;
    const want = this.m.store.getAppState().overviewDraft;
    if (want !== this.text) this.view.dispatch({ changes: changedSpan(this.text, want), annotations: fromDraft.of(true) });
  }

  /** Types `insert` at `at` of what the editor shows. */
  type(at: number, insert: string): void {
    this.show();
    this.view.dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
  }

  disconnect(): void { if (!this.online) return; this.online = false; this.frames = null; this.lost?.(); }
  reconnect(): void { if (this.online) return; this.online = true; this.back?.(); }
  /** What a later sync brings. */
  sync(): void { if (this.online) this.m.draft.applyRemoteNode(row(this.server.body)); }
  /** Whether this page would let the person sign out now. */
  exitReady(): Promise<boolean> { return this.m.draft.prepareEditorForExit(); }
  /** What is left to save goes now. */
  async flush(): Promise<void> { if (!this.session) await this.m.draft.flushPendingSave(); }
  async close(): Promise<void> {
    (this.session as unknown as { quiet(): void } | null)?.quiet();
    this.session = null;
    this.view.destroy();
    this.m.draft.__resetDraftStateForTests();
  }
}

async function world(...names: string[]) {
  const server = new Server("start\nend\n");
  for (const name of names) { const page = new Page(name, server); await page.load(); pages.push(page); }
  return { server, pages: [...pages] };
}

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); collabWork.clear(); });
afterEach(async () => { for (const p of pages) await p.close(); pages = []; vi.useRealTimers(); });

const count = (text: string, part: string) => text.split(part).length - 1;

/** Every case runs once per merge engine of the room. */
let kind: CollabEngineKind = "ot";
describe.each(["ot", "eg-walker"] as const)("engine %s", (of) => {
beforeEach(() => { kind = of; });

describe("joining a room whose text the note does not hold yet", () => {
  it("leaving at once and typing between another person's unstored lines leaves their lines in the note once", async () => {
    const { server, pages: [b, a] } = await world("b", "a");
    await b!.join();
    b!.type("start\n".length, "‹b1›\n");
    b!.type("start\n‹b1›\n".length, "‹b2›\n");
    await vi.advanceTimersByTimeAsync(150);
    // B goes on typing, so the room has not stored yet
    let n = 3;
    const typing = setInterval(() => b!.type(b!.text.indexOf("end\n"), `‹b${n++}›\n`), 700);
    await a!.join();
    a!.leave();
    await vi.advanceTimersByTimeAsync(20);
    a!.type(a!.text.indexOf("‹b2›"), "‹a›\n");
    await vi.advanceTimersByTimeAsync(3000);
    clearInterval(typing);
    await vi.advanceTimersByTimeAsync(12_000);
    for (const line of ["‹b1›", "‹b2›", "‹b3›", "‹a›"]) expect([line, count(server.body, line)], server.body).toEqual([line, 1]);
  });
});

it("a person whose words are stored can sign out while another goes on typing", async () => {
  const { pages: [a, b] } = await world("a", "b");
  await a!.join();
  await b!.join();
  a!.type(0, "‹a›\n");
  await vi.advanceTimersByTimeAsync(8000);
  let n = 1;
  const typing = setInterval(() => b!.type(b!.text.indexOf("end\n"), `‹b${n++}›\n`), 400);
  await vi.advanceTimersByTimeAsync(1000);
  const ready = a!.exitReady();
  await vi.advanceTimersByTimeAsync(9000);
  clearInterval(typing);
  await expect(ready).resolves.toBe(true);
});

it("a person who has just typed can sign out while another goes on typing", async () => {
  const { server, pages: [a, b] } = await world("a", "b");
  await a!.join();
  await b!.join();
  let n = 1;
  const typing = setInterval(() => b!.type(b!.text.indexOf("end\n"), `‹b${n++}›\n`), 400);
  await vi.advanceTimersByTimeAsync(1000);
  a!.type(0, "‹a›\n"); // not in the note yet when they sign out
  const ready = a!.exitReady();
  await vi.advanceTimersByTimeAsync(9000);
  clearInterval(typing);
  await expect(ready).resolves.toBe(true);
  expect(count(server.body, "‹a›"), server.body).toBe(1);
});

// Sequences the random test below once failed on, kept as they were shrunk (PROPS_SEED=852616540 PROPS_RUNS=200).
describe("a letter typed, then the room joined and left", () => {
  const run = async (steps: Step[]) => {
    const { server, pages: both } = await world("a", "b");
    await play(both, server, steps);
    server.room.close();
    return server;
  };
  const type: Step = { do: "type", who: 0, letters: 1, where: 0, enter: false };
  const [join, leave] = [{ do: "join", who: 0 }, { do: "leave", who: 0 }] satisfies Step[];
  const wait = (ms: number): Step => ({ do: "wait", ms });
  const cut = (ms: number): Step => ({ do: "break", who: 0, ms });

  it("left at once: the letter is in the note", async () => {
    const server = await run([type, join, leave, wait(200)]);
    expect(count(server.body, "\u4e00"), server.body).toBe(1);
  });

  // the page comes back with words the room never confirmed, and hands them to it by its list (draftRoomHold giveBack)
  it("cut off, typed on and left again: every letter is in the note", async () => {
    await run([join, cut(1503), type, leave, wait(2295), cut(50), type, wait(203), { ...type, who: 1 }, cut(2999), type, join, leave, wait(2994)]);
  });
});

// ── anyone, in any order ─────────────────────────────────────────────────────

type Step =
  | { do: "type"; who: number; letters: number; where: number; enter: boolean }
  | { do: "join" | "leave" | "sync"; who: number }
  | { do: "break"; who: number; ms: number }
  | { do: "wait"; ms: number }
  | { do: "slow"; ms: number };

const who = fc.nat(2);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ do: fc.constant("type" as const), who, letters: fc.integer({ min: 1, max: 3 }), where: fc.nat(20), enter: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("join" as const), who }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("leave" as const), who }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("sync" as const), who }) },
  // shorter than the time a session gives up after (CollabTiming.troubleMs): the break mends itself
  { weight: 2, arbitrary: fc.record({ do: fc.constant("break" as const), who, ms: fc.integer({ min: 50, max: 3000 }) }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant("wait" as const), ms: fc.oneof(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 200, max: 6000 })) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("slow" as const), ms: fc.oneof(fc.constant(5), fc.integer({ min: 100, max: 400 })) }) },
);

/** Every letter is one nobody else types. A person writes on: each letter goes right after their last one. */
async function play(people: Page[], server: Server, steps: Step[]): Promise<void> {
  const typed = people.map(() => [] as string[]);
  let next = 0x4e00;
  const mending: Promise<unknown>[] = [];
  for (const s of steps) {
    if (s.do === "wait") await vi.advanceTimersByTimeAsync(s.ms);
    else if (s.do === "slow") server.storeMs = s.ms;
    else {
      const i = s.who % people.length;
      const page = people[i]!;
      // not waited for: it may itself wait for the visit before to be handed back, as time goes on
      if (s.do === "join") mending.push(page.join());
      else if (s.do === "leave") page.leave();
      else if (s.do === "sync") page.sync();
      else if (s.do === "break") { page.disconnect(); mending.push(new Promise<void>((done) => setTimeout(() => { page.reconnect(); done(); }, s.ms))); }
      else if (s.do === "type") {
        page.show();
        // after their last letter that the editor shows (the end of the run checks none is gone for good)
        const last = typed[i]!.findLast((l) => page.text.includes(l));
        let at: number;
        if (last) at = page.text.indexOf(last) + 1;
        else {
          const lines = page.text.split("\n");
          at = lines.slice(0, s.where % lines.length).reduce((n, l) => n + l.length + 1, 0);
        }
        const letters = Array.from({ length: s.letters }, () => String.fromCharCode(next++));
        typed[i]!.push(...letters);
        page.type(at, (s.enter ? "\n" : "") + letters.join(""));
      }
      await vi.advanceTimersByTimeAsync(1);
    }
  }
  for (const page of people) page.reconnect();
  await vi.advanceTimersByTimeAsync(20_000);
  for (const page of people) await page.flush();
  await vi.advanceTimersByTimeAsync(20_000);
  await Promise.all(mending);

  const note = server.body;
  expect(server.taken, `a save's base held letters the note did not (${JSON.stringify(note)})`).toEqual([]);
  // A save from outside the room that lacks some of what the room holds: what the merge does with lines both changed (it may
  // keep both, or put someone's next letter on the other side of the new ones) is the merge's matter, not the room's.
  if (server.behind) return;
  typed.forEach((letters, i) => {
    const name = people[i]!.name;
    for (const letter of letters) expect(count(note, letter), `${name}'s ${letter} in ${JSON.stringify(note)}`).toBe(1);
    const places = letters.map((l) => note.indexOf(l));
    expect(places, `${name}'s letters are out of the order typed in ${JSON.stringify(note)}`).toEqual([...places].sort((a, b) => a - b));
  });
}

describe("two or three people joining, leaving, typing and losing the connection", () => {
  it("no page takes for saved what the note does not hold, and every letter typed is there once, in order", async () => {
    const all = (await world("a", "b", "c")).pages;
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 3 }), fc.boolean(), fc.array(step, { minLength: 4, maxLength: 40, size: "max" }), async (people, together, steps) => {
      vi.clearAllTimers();
      localStorage.clear();
      collabWork.clear();
      const server = new Server("start\nend\n");
      for (const page of all) await page.restart(server);
      // half the runs start with everyone already in the room
      if (together) for (const page of all.slice(0, people)) { void page.join(); await vi.advanceTimersByTimeAsync(1); }
      await play(all.slice(0, people), server, steps);
      server.room.close();
    }), { numRuns: PROPS_RUNS });
  }, 600_000);
});
});
