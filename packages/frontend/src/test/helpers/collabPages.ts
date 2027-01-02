// Two or more real tabs of a shared note for the tests: each in its own module registry (the session, the draft, the
// hand-back), against the real server room (backend modules/collab/room.ts) and the real merge the save uses; only the
// network between them is this file's. A tab can be cut off, frozen as the system stops a background one, closed or killed.
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { AsyncLocalStorage } from "node:async_hooks";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { CollabFrame } from "@onden/contract";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { Room, collabWork, type RoomStore } from "../../../../backend/src/modules/collab/room";
import { mergeBody } from "../../../../backend/src/services/eventLog/bodyMergeMoves";
import { createRoomEngine } from "../../../../backend/src/modules/collab/engine";
import { HANDBACK_MAX_UPDATES } from "@onden/markdown/contract";
import type { RoomLeft } from "../../lib/data/roomLeave";
import { RECORDS_TYPING } from "../../lib/data/typingDue";
import { TypingDesk, type TypingAnswer } from "./typingServer";

/** Versions kept in the recovery panel (a refused or unmatched save). */
export const keptVersions: { markdown: string }[] = [];
/** Lines both writers changed: the save keeps the writer's and asks the person about the other (not the recovery panel). */
export const conflicted: { markdown: string }[] = [];
/** Every notice any page showed. */
export const told: string[] = [];
// A file that sets the flag (the *.typing.test.ts twins) runs the same tests with recorded typing sent.
vi.mock("../../lib/data/typingDue", async (original) => {
  const real = await original<typeof import("../../lib/data/typingDue")>();
  return { ...real, RECORDS_TYPING: (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping === true || real.RECORDS_TYPING };
});
// (plain functions, not vi.fn: the runner keeps every mock with the promises it returned, and each of those holds the tab
// that asked, with its whole module registry)
vi.mock("../../lib/localDb", () => ({
  getPendingWrites: async () => [],
  addPendingWrite: async () => { running.getStore()?.sendTypingSoon(); return null; },
  getPlaceReads: async () => [],
  upsertNode: async () => null,
  flushLocalDbSync: async () => {},
  keepSentText: async () => {},
  getRejectedWrites: async () => [],
  dismissRejectedWrite: async () => {},
  storeRejectedWrite: async (write: { body: string }) => { keptVersions.push(JSON.parse(write.body) as { markdown: string }); return { id: keptVersions.length, ...write, rejection: "kept" }; },
}));

const NOTE = "n";
/** The text of the typing record a room's editor keeps on the device (typingRecord.ts `roomTypingTail`), or null. */
const roomTail = (writer: string): string | null => {
  const key = Object.keys(localStorage).find((k) => k.includes("onden.typing.tail:") && k.includes(writer));
  return key ? (JSON.parse(localStorage.getItem(key)!) as { record?: { screen: string } }).record?.screen ?? null : null;
};
export const row = (markdown: string) => ({ id: NOTE, title: "T", slug: "t", markdown, source_type: "manual" as const, node_type: "content" as const });
const offline = () => Object.assign(new TypeError("offline"), { collab: "offline" as const });

/** `stays` false: a page ends its session over a broken connection, as a page whose network does not carry the room's stream does: what it
 *  had then goes by the record. Suites where that matters run once each way (`CUTS`). */
export const rooms: { stays: boolean } = { stays: true };
/** Whether a page cut off for a short while is still in its room. */
export const stays = () => rooms.stays;
/** The two ways a suite runs: [name, rooms.stays]. */
export const CUTS = [["stays in the room", true], ["ends its session", false]] as const;

/** The server: the note, its room, and the rooms that closed idle. */
export class NoteServer {
  body = "start\n";
  private typing = new TypingDesk(this.body);
  private event = 1;
  room: Room | null = null;
  private retired: Room[] = [];
  /** The room's own save timers. */
  timing = { idleFlushMs: 1500, maxFlushMs: 5000 };
  // What recorded typing needs of the browser, only where it is sent. A new server is a new run: the one before may have
  // ended with timers cleared, and the fake database's work runs on timers, so it would never answer again.
  constructor() {
    if (!RECORDS_TYPING) return;
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    locks();
  }
  private store: RoomStore = { write: async ({ base, text, typing }) => {
    const markdown = this.save(text, base);
    this.typing.mark(typing ?? []);
    return { markdown, eventId: String(++this.event) };
  } };

  save(text: string, base: string): string {
    const { merged, conflicts } = mergeBody(base, text, this.body);
    // lines both changed: the real save keeps the writer's and puts the other's in the inbox, where the person is asked
    for (const c of conflicts) conflicted.push({ markdown: c.current });
    this.typing.hold(base, text, merged);
    this.typing.mark(this.room?.writesIn(text) ?? []);
    return (this.body = merged);
  }
  /** An ordinary PATCH from a page: the room hears of it, as announceBodyCommitted tells it. */
  async patch(text: string, base: string): Promise<string> {
    const before = this.body;
    this.save(text, base);
    if (this.body !== before) await this.room?.external(this.body, String(++this.event));
    return this.body;
  }
  /** A save of recorded typing (services/typingDelivery.ts). */
  async takeTyping(markdown: string, typing: Parameters<TypingDesk["take"]>[1]): Promise<TypingAnswer> {
    this.deliveries++;
    const room = this.room && !this.room.isClosed ? this.room : null;
    if (room) {
      for (const writer of typing.after) await room.seal(writer);
      await room.flush();
      const taken = await this.typing.takenByRoom(room, markdown, typing);
      if (taken) return { markdown: this.body, typing_taken: taken };
    }
    const answer = await this.typing.take(markdown, typing, () => this.body, (text, base) => this.patch(text, base));
    if (room && !answer.error) await room.seal(typing.writer);
    return answer;
  }
  /** How many saves of recorded typing reached this server, and how many lists were handed back to its rooms. */
  deliveries = 0;
  handBacks = 0;
  open(): Room {
    if (!this.room || this.room.isClosed) this.room = new Room(NOTE, this.body, String(this.event), this.store, this.timing, undefined, createRoomEngine(this.body, { maxLength: 1e7 }));
    return this.room;
  }
  async handBack(clientId: string, version: number, changes: unknown[]): Promise<boolean> {
    this.handBacks++;
    const room = this.room?.authorOf(clientId) ? this.room : this.retired.find((r) => r.authorOf(clientId));
    if (!room) return false;
    const stored = await room.handBack(clientId, version, changes);
    // a closed room's save is heard by the open one, as announceBodyCommitted tells it
    if (room !== this.room) await this.room?.external(this.body, String(++this.event));
    return stored;
  }
  async closeIdle(): Promise<void> {
    const room = this.room;
    if (!room || room.size > 0) return;
    await room.flush();
    if (room.hasPendingEdits() || room.size > 0 || this.room !== room) return;
    room.close("idle"); this.retired.push(room); this.room = null;
  }
  /** `stored`: a stop signal, the rooms store first; otherwise a crash. Either way no room remembers anything after it. */
  async restart(stored: boolean): Promise<void> {
    if (stored) await this.room?.flush();
    this.room?.close("replaced");
    this.room = null; this.retired = [];
  }
}

/** One of the owner's devices that joined the server (backend modules/collab/hubForward.ts): a copy of the note of its own,
 *  brought together with the server's by an exchange, and a room that is the server's, reached through this device. Its page
 *  reaches this backend whatever the network does; `linked` and `refused` are about the way from here to the server. */
export class JoinedDevice {
  body: string;
  /** The text both had at the last exchange. */
  private base: string;
  linked = true;
  /** The server will not take this device until its owner does something (removed, a second person, a restored server). */
  refused = false;
  private busy: Promise<unknown> = Promise.resolve();
  private typing: TypingDesk;
  constructor(readonly server: NoteServer) { this.body = this.base = server.body; this.typing = new TypingDesk(server.body); }

  /** An ordinary save by this device's page. */
  save(text: string, base: string): string {
    const { merged, conflicts } = mergeBody(base, text, this.body);
    for (const c of conflicts) conflicted.push({ markdown: c.current });
    this.typing.hold(base, text, merged);
    return (this.body = merged);
  }
  /** A save of recorded typing by this device's page: the device has the marks of its own pages. */
  takeTyping(markdown: string, typing: Parameters<TypingDesk["take"]>[1]): Promise<TypingAnswer> {
    return this.typing.take(markdown, typing, () => this.body, (text, base) => this.save(text, base));
  }
  /** One exchange at a time, as the device's backend runs them. False: not reached, or refused. */
  exchange(): Promise<boolean> {
    const next = this.busy.then(async () => {
      if (!this.linked || this.refused) return false;
      const mine = this.body;
      const theirs = mine === this.base ? this.server.body : await this.server.patch(mine, this.base);
      // (saved here while the server was taking it: still to go)
      this.body = this.body === mine ? theirs : mergeBody(mine, this.body, theirs).merged;
      this.typing.hold(this.body);
      this.base = theirs;
      return true;
    });
    this.busy = next.catch(() => {});
    return next;
  }
}

/** The server's answer to the sign-in requests: signed in, or signed out. */
const session = () => new Response(JSON.stringify({ user: { id: "user-ann", name: "ann", email: "ann@example.test" }, session: {} }));

/** Long enough for a taken-up record to reach the server. */
const TAKE_UP_MS = 520;

/** Which tab is running now: what it sets going (timers, answers, frames) is its own, and stops while it is frozen. */
const running = new AsyncLocalStorage<Page>();
const restore: (() => void)[] = [];
function timersPerPage(): void {
  const set = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const page = running.getStore();
    return set(() => (page ? page.run(() => fn(...args)) : fn(...args)), ms);
  });
  // the window and document are shared by the test's tabs: a page event reaches only the tabs that are not stopped, and a
  // closed tab's listeners go with it
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    type Listener = EventListenerOrEventListenerObject | null;
    // (assigned, not spied: a spy keeps every call's arguments, and with them every closed tab's modules)
    restore.push(() => { target.addEventListener = add; target.removeEventListener = remove; });
    target.addEventListener = (type: string, listener: Listener, options?: AddEventListenerOptions | boolean) => {
      const page = running.getStore();
      if (!page || typeof listener !== "function") return add(type, listener, options);
      const own = (event: Event) => { if (!page.frozen) running.run(page, () => listener.call(target, event)); };
      page.listeners.push({ target, type, listener, own, remove: () => remove(type, own, options) });
      add(type, own, options);
    };
    target.removeEventListener = (type: string, listener: Listener, options?: EventListenerOptions | boolean) => {
      const own = running.getStore()?.listeners.find((l) => l.target === target && l.type === type && l.listener === listener)?.own;
      remove(type, own ?? listener!, options);
    };
  }
}

/** The browser's Web Locks, held by a tab until it lets go or is gone. */
const heldLocks = new Map<string, { page: Page | undefined; free: () => void; over: Promise<void> }>();
export function freeLocksOf(page: Page): void { for (const lock of [...heldLocks.values()]) if (lock.page === page) lock.free(); }
function locks(): void {
  heldLocks.clear();
  const request = (name: string, a: unknown, b?: unknown): Promise<unknown> => {
    const run = (typeof a === "function" ? a : b) as (lock: object | null) => unknown;
    const page = running.getStore();
    // (a tab closed and loaded again is this file's same Page: what the closed one still waited for never comes)
    const life = page?.life;
    const closed = () => page !== undefined && (page.dead || page.life !== life);
    if (closed()) return new Promise(() => {});
    return (async () => {
      if (heldLocks.has(name) && (a as { ifAvailable?: boolean }).ifAvailable) return run(null);
      while (heldLocks.has(name)) await heldLocks.get(name)!.over;
      if (closed()) return new Promise(() => {});
      let free!: () => void;
      const gone = new Promise<void>((r) => { free = () => { if (heldLocks.get(name) === mine) heldLocks.delete(name); r(); }; });
      const mine = { page, free: () => free(), over: gone };
      heldLocks.set(name, mine);
      try { return await Promise.race([Promise.resolve(run({ name })), gone]); } finally { free(); }
    })();
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request, query: async () => ({ held: [...heldLocks.keys()].map((name) => ({ name })), pending: [] }) } });
}

/** When the next request dies: before the server sees it, or after, with the answer lost. */
type Cut = "none" | "before" | "after";

/** Every tab of the running test: closed when it ends. */
export const pages: Page[] = [];
export const setTabs = (...list: Page[]) => { pages.splice(0, pages.length, ...list); };
/** The run is over: every tab goes, and then the room its server still has open. An open room is listed with its module
 *  (what a server drains before it stops) and holds its members' tabs, each with a whole module registry. */
export async function closeTabs(): Promise<void> {
  for (const page of pages) await page.close();
  for (const server of new Set(pages.map((page) => page.server))) await server.restart(false);
  setTabs();
}
/** One tab. `reload` gives it a fresh module registry over the same account storage, as a reload does. */
export class Page {
  dead = false;
  /** Counts the tabs this page has been: up by one each time it closes. */
  life = 0;
  online = true;
  /** The server answers every save of recorded typing with an error of its own (503); joining the room still works. */
  typingDown = false;
  /** The server refuses every save of recorded typing: this person may not edit the note any more. */
  typingForbidden = false;
  /** The server refuses every ordinary save of the body, the same way. */
  saveForbidden = false;
  /** Every send to the room fails while its frames still arrive. */
  sendDown = false;
  /** The sign-in ran out (or another tab signed in as someone else): every request is answered 401, and an ordinary save waits
   *  in the queue until the person signs in again (`reconnect`). */
  signedOut = false;
  /** How long the server takes to answer a hand-back. */
  handBackDelayMs = 0;
  cut: Cut = "none";
  /** Run once while the named request of the next visit is under way: the server has done it, the page has no answer yet. */
  during: { save?: () => Promise<void> | void; join?: () => Promise<void> | void } = {};
  private async meanwhile(at: "save" | "join"): Promise<void> {
    const work = this.during[at];
    delete this.during[at];
    await work?.();
  }
  private frames: ((frame: CollabFrame) => void) | null = null;
  private down: (() => void) | null = null;
  private session: import("../../modules/collab/session").CollabSession | null = null;
  private view!: EditorView;
  /** Ordinary saves made while offline: the durable queue, which survives a reload. */
  queue: { text: string; base: string }[] = [];
  ended: string[] = [];
  /** At each send to the room: the editor's text, and the text of this editor's record on this device at that moment. */
  sent: { text: string; record: string | null }[] = [];
  private m!: Awaited<ReturnType<typeof load>>;
  private api: ReturnType<typeof vi.fn> | null = null;
  /** The app asked for the reload that ends a sign-out: the person can type no more here. */
  reloading = false;
  /** A tab the system stopped in the background (SIGSTOP, a phone saving battery): none of its code runs, so no timer
   *  fires, no answer or frame reaches it and it writes nothing to storage, until `wake`. */
  frozen = false;
  private parked: (() => void)[] = [];
  listeners: { target: EventTarget; type: string; listener: unknown; own: EventListener; remove: () => void }[] = [];

  /** Runs `work` as this tab's, or holds it until the tab wakes. */
  run(work: () => void): void {
    if (this.frozen) this.parked.push(work);
    else running.run(this, work);
  }

  /** `value`, once this tab is awake. */
  private awake<T>(value: T): Promise<T> {
    return new Promise((resolve) => this.run(() => resolve(value)));
  }

  /** What `work` of this tab answers. Sending recorded typing takes its turns on timers (the browser's database, the tabs' lock),
   *  which run on while a browser waits. */
  private async waited<T>(work: () => Promise<T>): Promise<T | "gets nowhere"> {
    const answer = running.run(this, work);
    if (!RECORDS_TYPING) return answer;
    let done = false;
    const over = () => { done = true; };
    void answer.then(over, over);
    for (let turn = 0; turn < 500 && !done; turn++) await vi.advanceTimersByTimeAsync(20);
    return done ? answer : "gets nowhere";
  }
  /** Has what is typed saved; a send that gets nowhere is waited for no longer. */
  private async flush(): Promise<void> {
    await this.waited(async () => {
      await this.m.draft.flushPendingSave();
      // (draftTyping.settle waits for the queue's round, and the queue here is not the real one: its round is this send)
      if (RECORDS_TYPING && this.online && !this.dead) await this.m.sender.typingSender.send(NOTE).catch(() => {});
    });
  }

  /** What the ordinary editor holds is on the device already (lib/data/draftJournal.ts): here, sent or in the queue. Asked again
   *  after each: words typed on a left room's text become the draft's own only once that text is handed over. */
  private async keepDraft(): Promise<void> {
    for (let tries = 0; tries < 5 && !this.session && !["saved", "queued"].includes(this.status); tries++) await this.flush();
  }

  async freeze(): Promise<void> {
    if (this.frozen) return;
    await this.keepDraft();
    this.frozen = true;
  }

  wake(): void {
    if (!this.frozen) return;
    this.frozen = false;
    for (const work of this.parked.splice(0)) this.run(work);
  }

  /** Set: this page is on a joined device, and talks to that device's backend. */
  device: JoinedDevice | null = null;
  /** The note as this page's own backend has it. */
  private get here(): string { return this.device?.body ?? this.server.body; }

  /** `user`: whose account the tab is signed in to (a second tab of one person shares the first one's storage). */
  constructor(readonly name: string, readonly server: NoteServer, readonly user = name) {}

  async load(): Promise<void> { await running.run(this, () => this.boot()); }

  private async boot(): Promise<void> {
    vi.resetModules();
    // each tab its own request function (a module mocked once would be shared by every registry)
    const api = vi.fn();
    this.api = api;
    vi.doMock("../../lib/api", async (original) => ({ ...await original<typeof import("../../lib/api")>(), api }));
    const m = await load();
    await m.engine.clientEngineFor("eg-walker");
    this.m = m;
    this.dead = false;
    this.reloading = false;
    m.account.bindAccountStorage(`user-${this.user}`, "");
    m.store.resetAppState({ data: { ...m.api.noWorkspaceData, nodes: [row(this.here)] }, selectedId: NOTE, online: true });
    m.draft.resetDraftForNode(row(this.here));
    let seen = 0;
    m.store.subscribeApp(() => {
      const toasts = m.store.getAppState().toasts;
      for (const toast of toasts.slice(Math.min(seen, toasts.length))) told.push(toast.message);
      seen = toasts.length;
    });
    api.mockImplementation((path: string, init?: RequestInit) => this.request(m, path, init).then((answer) => this.awake(answer), async (error) => { throw await this.awake(error); }));
  }

  private async request(m: Page["m"], path: string, init?: RequestInit): Promise<unknown> {
    if (this.dead || m !== this.m) return new Promise(() => {});
    const body = JSON.parse(String(init?.body ?? "{}")) as { markdown?: string; base_markdown?: string; client_id: string; version: number; updates: { changes: unknown }[]; typing?: Parameters<TypingDesk["take"]>[1] };
    const { typing } = body;
    const answered = (answer: TypingAnswer) => {
      if (answer.error) throw new m.api.ApiError(409, JSON.stringify(answer));
      return { ...row(answer.markdown), typing_taken: answer.typing_taken };
    };
    if (this.signedOut && this.online) {
      if (!typing && init?.method !== undefined && body.markdown !== undefined) { this.queue.push({ text: body.markdown, base: body.base_markdown! }); return row(body.markdown); }
      throw new m.api.ApiError(401, JSON.stringify({ error: "unauthorized" }));
    }
    const through = async <T>(work: () => Promise<T> | T): Promise<T> => {
      if (!this.online || this.cut === "before") throw offline();
      const answer = await work();
      if (this.cut === "after") throw offline();
      return answer;
    };
    if (path.endsWith("/handback")) return through(async () => {
      if (this.handBackDelayMs) await new Promise((resolve) => setTimeout(resolve, this.handBackDelayMs));
      // the route reads at most this many (routes.ts handBackBody): past it the server answers 400 and places nothing
      if (body.updates.length > HANDBACK_MAX_UPDATES) throw new m.api.ApiError(400, JSON.stringify({ error: "invalid_body" }));
      const device = this.device;
      if (device?.refused) throw new m.api.ApiError(409, JSON.stringify({ error: "room_closed" }));
      if (device && !device.linked) throw new m.api.ApiError(502, "");
      const stored = await this.server.handBack(body.client_id, body.version, body.updates.map((u) => u.changes));
      if (device && !(await device.exchange())) throw new m.api.ApiError(502, "");
      return { stored };
    });
    if (this.device) {
      // the device's own backend: it answers with no network, and keeps what is saved
      if (typing) { const answer = await this.device.takeTyping(body.markdown!, typing); await this.device.exchange(); return answered({ ...answer, markdown: this.device.body }); }
      if (body.markdown !== undefined) { this.device.save(body.markdown, body.base_markdown!); await this.device.exchange(); }
      return row(this.device.body);
    }
    if (init?.method === undefined) return through(() => row(this.server.body));
    // the ordinary save: offline it waits in the queue, which the page counts as kept
    if (body.markdown === undefined) return row(this.server.body);
    if (typing) return through(async () => {
      if (this.typingForbidden) throw new m.api.ApiError(403, JSON.stringify({ error: "forbidden" }));
      if (this.typingDown) throw new m.api.ApiError(503, JSON.stringify({ error: "unavailable" }));
      const answer = answered(await this.server.takeTyping(body.markdown!, typing));
      await this.meanwhile("save");
      return answer;
    });
    if (!this.online) { this.queue.push({ text: body.markdown, base: body.base_markdown! }); return row(body.markdown); }
    if (this.saveForbidden) throw new m.api.ApiError(403, JSON.stringify({ error: "forbidden" }));
    const saved = row(await this.server.patch(body.markdown, body.base_markdown!));
    await this.meanwhile("save");
    return saved;
  }

  private leaveRoom: (() => void) | null = null;
  private dropping: ReturnType<typeof setTimeout> | null = null;

  private transport(m: Page["m"]): import("../../modules/collab/session").CollabTransport {
    const gate = async <T>(work: () => Promise<T> | T): Promise<T> => {
      if (this.dead || m !== this.m) return new Promise<T>(() => {});
      if (!this.online || this.cut === "before" || this.device?.linked === false) throw offline();
      if (this.device?.refused) throw Object.assign(new Error("closed"), { collab: "behind" });
      const answer = await work();
      if (this.cut === "after") throw await this.awake(offline());
      return this.awake(answer);
    };
    let room: Room;
    return {
      join: async () => {
        if (this.device && !(await this.device.exchange())) throw offline();
        const answer = await gate(() => {
          room = this.server.open();
          const joined = room.join({ actorId: this.name, name: this.name, tokenId: undefined }, true, () => {});
          if (this.device && joined.doc !== this.device.body) { room.leave(joined.member.client_id); throw Object.assign(new Error("closed"), { collab: "behind" }); }
          return { ...(this.device ? { own_copy: true as const } : {}), client_id: joined.member.client_id, version: joined.version, doc: joined.doc, can_edit: true, participants: joined.participants, engine: "eg-walker" as const, history: structuredClone(joined.history), ...(joined.typing ? { typing: joined.typing } : {}), ...(joined.typing_unstored ? { typing_unstored: joined.typing_unstored } : {}) };
        });
        await this.meanwhile("join");
        return answer;
      },
      send: (_n, clientId, version, changes, key) => gate(() => {
        if (this.sendDown) throw offline();
        this.sent.push({ text: this.view.state.doc.toString(), record: m.leave.leftRecords.entries().find(([, r]) => r.clientId === clientId)?.[1].text ?? roomTail(clientId) });
        if (room.isClosed) throw Object.assign(new Error("closed"), { collab: "behind" });
        const r = room.submit(clientId, version, changes, key);
        if (!r.ok) throw Object.assign(new Error(r.reason), { collab: "behind" });
        return { version: r.version };
      }),
      cursor: async () => ({ placed: true }),
      // as the server answers it (rooms.ts memberRoom): a room that closed, or no longer has this editor, says so
      here: (_n, clientId) => gate(() => { if (room.isClosed || !room.memberOf(clientId)) throw Object.assign(new Error("closed"), { collab: "behind" }); }),
      leave: (_n, clientId) => { if (this.online && !this.dead) room.leave(clientId); },
      openStream: (_n, clientId, since, handlers) => {
        this.down = handlers.down;
        this.leaveRoom = () => room.leave(clientId);
        // frames arrive only while the connection holds; a broken stream stays broken until the session opens another
        const deliver = (frame: CollabFrame) => { this.run(() => { if (this.online && this.device?.linked !== false && !this.dead && this.frames === push) handlers.frame(frame); }); };
        // a device says "saved" only once it has the text; while it cannot take it, the frame waits (here: is dropped, a later one follows)
        const push = (frame: CollabFrame) => {
          const device = this.device;
          if (frame.kind === "saved" && device) void device.exchange().then((got) => { if (got) deliver(frame); });
          else deliver(frame);
        };
        this.frames = push;
        room.attach(clientId, push);
        const missed = room.engine.since(since) ?? [];
        if (missed.length) push({ kind: "updates", from: since, updates: missed.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
        // as the server does when a stream opens (rooms.ts attachStream)
        if (room.storedVersion > 0) push({ kind: "saved", version: room.storedVersion });
        return () => { if (this.frames === push) this.frames = null; };
      },
      newBatchKey: () => m.uuid.randomUUID(),
      failure: (error) => (error as { collab?: "behind" }).collab ?? "offline",
    };
  }

  get inRoom(): boolean { return this.session !== null; }
  get text(): string { return this.m.store.getAppState().overviewDraft; }
  get status() { return this.m.store.getAppState().saveStatus; }

  /** Opens the note: what was left behind goes first, then the room. */
  async open(): Promise<void> { if (!this.frozen) await running.run(this, () => this.visit()); }

  private async visit(): Promise<void> {
    const m = this.m;
    void m.hold.resumeLeftRooms?.().catch(() => {});
    await vi.advanceTimersByTimeAsync(TAKE_UP_MS);
    if (!this.online || this.session) return;
    await this.flush();
    await vi.advanceTimersByTimeAsync(20);
    const slot = new Compartment();
    this.view?.destroy();
    this.view = new EditorView({ state: EditorState.create({ doc: this.text, extensions: [
      slot.of([]),
      EditorView.updateListener.of((u) => { if (u.docChanged && m === this.m) m.draft.typeIntoDraft(NOTE, { markdown: u.state.doc.toString() }); }),
    ] }) });
    const view = this.view;
    const session = new m.session.CollabSession({
      noteId: NOTE, host: { view: () => view, attach: (ext) => view.dispatch({ effects: slot.reconfigure(ext ?? []) }) },
      transport: this.transport(m), hold: m.hold.holdNoteForRoom, onOthers() {},
      onEnd: (reason) => { this.ended.push(reason); if (this.session === session) this.session = null; },
      timing: { sendDebounceMs: 100, resendMs: 500, cursorMs: 100, troubleMs: 2000, silenceMs: 60_000, settleMs: 1000 },
    });
    this.session = session;
    // (in place of asking for the room again, once it has been out of reach for troubleMs)
    const inner = session as unknown as { reconnect(): Promise<void>; end(reason: "connection"): void };
    if (!rooms.stays) inner.reconnect = async () => inner.end("connection");
    if (await session.start() !== "joined" && this.session === session) this.session = null;
  }

  /** Puts a line of its own before line `where`. */
  type(line: string, where: number): void { if (!this.frozen && !this.reloading) running.run(this, () => this.insert(line, where)); }

  private insert(line: string, where: number): void {
    const at = (text: string) => { const lines = text.split("\n"); return lines.slice(0, where % lines.length).reduce((n, l) => n + l.length + 1, 0); };
    if (this.session) {
      this.view.dispatch({ changes: { from: at(this.view.state.doc.toString()), insert: `${line}\n` }, userEvent: "input.type" });
      return;
    }
    const text = this.text;
    this.m.draft.typeIntoDraft(NOTE, { markdown: `${text.slice(0, at(text))}${line}\n${text.slice(at(text))}` });
  }

  /** An IME composition on a page no room holds: the editor keeps the text it had when it began (text from outside waits for
   *  the composition's end, components/EditorNoteText), so what it writes is made on that text. Returns the person choosing
   *  the word: it goes in where the phonetics stood. */
  compose(where: number): (line: string) => void {
    const owner = Symbol();
    let before = "", at = 0;
    const write = (word: string) => this.m.draft.typeIntoDraft(NOTE, { markdown: `${before.slice(0, at)}${word}${before.slice(at)}` });
    running.run(this, () => {
      before = this.text;
      const lines = before.split("\n");
      at = lines.slice(0, where % lines.length).reduce((n, l) => n + l.length + 1, 0);
      this.m.draft.setEditorComposing(NOTE, true, owner);
      write("ㄋㄧ\n");
    });
    return (line) => running.run(this, () => { write(`${line}\n`); this.m.draft.setEditorComposing(NOTE, false, owner); });
  }

  /** Rewrites a line typed before. */
  correct(line: string, to: string): void { running.run(this, () => this.rewrite(line, to)); }

  private rewrite(line: string, to: string): void {
    const text = this.session ? this.view.state.doc.toString() : this.text;
    const from = text.indexOf(line);
    if (this.session) this.view.dispatch({ changes: { from, to: from + line.length, insert: to }, userEvent: "input.type" });
    else this.m.draft.typeIntoDraft(NOTE, { markdown: text.slice(0, from) + to + text.slice(from + line.length) });
  }

  /** The person moves to another note, or closes the editor. */
  leave(): void { if (!this.frozen) running.run(this, () => this.session?.stop()); }

  disconnect(): void {
    this.online = false; this.run(() => this.down?.()); this.frames = null;
    // as the server does with a member whose stream stays broken (rooms.ts reconnectGraceMs)
    const leave = this.leaveRoom;
    if (leave) this.dropping = setTimeout(leave, 20_000);
  }

  async reconnect(): Promise<void> {
    this.online = true; this.cut = "none"; this.signedOut = false; this.sendDown = false;
    if (this.dropping) clearTimeout(this.dropping);
    if (this.device) { this.device.linked = true; await this.device.exchange(); }
    this.sendTypingSoon();
    for (const save of this.queue.splice(0)) await this.server.patch(save.text, save.base);
  }

  /** The queue's turn for the row that says there is typing to send. */
  sendTypingSoon(): void {
    if (!this.m.typingDue.RECORDS_TYPING) return;
    this.run(() => { setTimeout(() => { if (this.online && !this.dead) void this.m.sender.typingSender.send(NOTE).catch(() => {}); }, 0); });
  }

  /** The tab is closed (no goodbye reaches anyone when offline) and the note opened again in a new one. `killed`: the
   *  system took the tab (a crash, a phone reclaiming memory): no pagehide, so nothing is written on the way out. */
  async reload(killed = false): Promise<void> {
    await this.end(killed);
    await this.load();
  }

  /** The tab goes: closed, or `killed` (no page event, nothing written on the way out). */
  async end(killed: boolean): Promise<void> {
    await vi.advanceTimersByTimeAsync(20);
    if (!killed) window.dispatchEvent(new Event("pagehide"));
    if (!this.frozen) await this.keepDraft();
    await this.close();
  }

  /** What a page does when the person goes to another note: takes up what pages that are gone left (CollabBridge). */
  async takeUpLeft(): Promise<void> {
    if (!this.frozen) running.run(this, () => { void this.m.hold.resumeLeftRooms().catch(() => {}); });
    await vi.advanceTimersByTimeAsync(TAKE_UP_MS);
  }

  async close(): Promise<void> {
    // the tab is gone: nothing of it runs again (its timers are still the test's, so what they belong to is emptied)
    this.dead = true; this.life++; this.frames = null; this.frozen = false; this.parked = [];
    freeLocksOf(this);
    (this.session as unknown as { quiet(): void } | null)?.quiet();
    this.session = null;
    // (an editor left alive stays observed by the window's document)
    this.view?.destroy();
    await this.m.moduleState.clearModuleState("all");
    for (const listener of this.listeners.splice(0)) listener.remove();
    // (the test runner keeps every mock: emptied, it lets this tab's modules go)
    this.api?.mockReset();
  }

  /** Asks who is signed in and hears other tabs sign out, as the app's gate does (components/LoginGate). */
  async watchSession(): Promise<void> {
    vi.stubGlobal("fetch", async () => session());
    running.run(this, () => this.m.sessions.subscribeSession(() => {}));
    await vi.advanceTimersByTimeAsync(20);
  }

  /** Storage as another tab writes it between this page reading the records and acting on them: `then` over `now`. */
  whileRecordsAreRead(now: RoomLeft, then: RoomLeft): void {
    const records = this.m.leave.leftRecords;
    running.run(this, () => records.put(now.clientId, now));
    const read = records.entries;
    vi.spyOn(records, "entries").mockImplementationOnce(() => {
      const found = read();
      records.put(then.clientId, then);
      return found;
    });
  }

  /** Whether this page would let the person sign out now (nothing of theirs only in memory or waiting on a room). */
  async exitReady(): Promise<boolean> { return await this.waited(() => this.m.draft.prepareEditorForExit()) === true; }

  /** The account menu's sign-out, as the app does it (lib/signOut). The request fails offline, or with \`lost\`: the sign-out
   *  is then called off. True when granted: the page has reloaded and is gone, and \`load\` is the person signing in again. */
  async signOut(lost = false): Promise<boolean> {
    let granted = false, done = false;
    running.run(this, () => {
      // only the request is this file's: the app's own sign-out runs, and tells the other tabs (lib/sessionStore)
      const down = lost || !this.online;
      vi.stubGlobal("fetch", async (url: string) => { if (down && url.endsWith("/sign-out")) throw offline(); return session(); });
      this.m.signOut.pageLifecycle.reload = () => { this.reloading = true; };
      void this.m.signOut.signOutOfAccount().then(() => { granted = true; }, () => {}).finally(() => { done = true; });
    });
    for (let waited = 0; !done && waited < 40_000; waited += 500) await vi.advanceTimersByTimeAsync(500);
    expect(done, `${this.name}: sign-out never settled`).toBe(true);
    if (granted) await this.end(false);
    return granted;
  }

  /** What a later sync brings. */
  sync(): void { if (this.online && !this.frozen) running.run(this, () => this.m.draft.applyRemoteNode(row(this.here))); }

  /** A device loses the way to its server; its own backend still answers. */
  unlink(): void { this.device!.linked = false; this.run(() => this.down?.()); this.frames = null; }
}

async function load() {
  return {
    api: await import("../../lib/api"),
    store: await import("../../lib/appStore"),
    account: await import("../../lib/accountStorage"),
    draft: await import("../../lib/data/draftActions"),
    typingDue: await import("../../lib/data/typingDue"),
    sender: await import("../../lib/data/typingSender"),
    hold: await import("../../lib/data/draftRoomHold"),
    leave: await import("../../lib/data/roomLeave"),
    session: await import("../../modules/collab/session"),
    engine: await import("../../modules/collab/engine"),
    uuid: await import("../../lib/uuid"),
    moduleState: await import("../../lib/moduleState"),
    auth: await import("../../lib/auth-client"),
    signOut: await import("../../lib/signOut"),
    sessions: await import("../../lib/sessionStore"),
  };
}

/** The clock, the storage and what was kept, fresh for each test; every tab closed after it. */
export function eachTestStartsClean(): void {
beforeEach(() => { vi.useFakeTimers(); timersPerPage(); localStorage.clear(); keptVersions.length = conflicted.length = told.length = 0; collabWork.clear(); });
afterEach(async () => { await closeTabs(); for (const back of restore.splice(0)) back(); vi.useRealTimers(); });
}

export async function peopleOnNote(...names: string[]) {
  const server = new NoteServer();
  setTabs(...names.map((n) => new Page(n, server)));
  for (const p of pages) { await p.load(); await p.open(); }
  return { server, pages };
}

/** Everything comes back, and everything gets the time it needs. */
export async function settle(server: NoteServer, all: Page[]): Promise<void> {
  for (const p of all) await p.reconnect();
  for (let round = 0; round < 3; round++) {
    await vi.advanceTimersByTimeAsync(20_000);
    for (const p of all) { p.leave(); await vi.advanceTimersByTimeAsync(10_000); }
    await server.room?.flush();
    for (const p of all) { p.sync(); await p.open(); }
  }
  await vi.advanceTimersByTimeAsync(20_000);
  await server.room?.flush();
  for (const p of all) p.sync();
  await vi.advanceTimersByTimeAsync(100);
}

export const times = (text: string, line: string) => text.split(line).length - 1;

/** What a page says when it keeps a version in the recovery panel instead of writing it (lib/data/keptWords.ts). */
const KEPT_NOTICE = /^Some of what you typed could not be (matched with the shared note|saved into the note)\. Nothing was overwritten: your version is kept here for you to copy\.$/;

/** A tab killed without a page event loses what it typed in its last moments: the device keeps typing a short while after the
 *  key (draftRoomHold WRITE_EVERY_MS, as draftJournal does for the ordinary save), not on every key. Lines typed that close to a
 *  kill may be missing (never doubled); everything else must be there. */
export const UNKEPT_BEFORE_KILL_MS = 300 + 20;

export function checkLines(server: NoteServer, all: Page[], typed: string[], label: string, mayVanish: ReadonlySet<string> = new Set()): { inKept: number; inConflict: number; vanished: number } {
  let inKept = 0, inConflict = 0, vanished = 0;
  for (const line of typed) {
    const n = times(server.body, line);
    expect(n, `${label}: "${line}" in ${JSON.stringify(server.body)}`).toBeLessThanOrEqual(1);
    if (n === 1) continue;
    if (mayVanish.has(line) && !keptVersions.some((k) => k.markdown.includes(line))) { vanished++; continue; }
    // in the recovery panel, and the person was told so
    if (keptVersions.some((k) => k.markdown.includes(line))) {
      inKept++;
      expect(told, `${label}: "${line}" was kept but nobody was told`).toContainEqual(expect.stringMatching(KEPT_NOTICE));
      continue;
    }
    // two writers changed the same line: the save asks the person about the other version (the merge's own way, not this change's)
    inConflict++;
    expect(conflicted.some((k) => k.markdown.includes(line)), `${label}: "${line}" is lost; note ${JSON.stringify(server.body)} kept ${JSON.stringify(keptVersions)}`).toBe(true);
  }
  for (const p of all) expect(p.text, `${label}: ${p.name} differs from the note`).toBe(server.body);
  return { inKept, inConflict, vanished };
}

export const once = (server: NoteServer, ...lines: string[]) => {
  for (const line of lines) {
    const where = `${line} in ${JSON.stringify(server.body)} kept ${JSON.stringify(keptVersions)}`;
    expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), where).toBeGreaterThanOrEqual(1);
    expect(times(server.body, line), where).toBeLessThanOrEqual(1);
  }
};
/** Stricter: in the note or in the recovery panel, not both. */
export const onceOnly = (server: NoteServer, ...lines: string[]) => {
  for (const line of lines) expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), `${line} in ${JSON.stringify(server.body)} kept ${JSON.stringify(keptVersions)}`).toBe(1);
};
export const records = (user = "") => Object.keys(localStorage).filter((key) => /onden\.(collab\.left|typing\.tail):/.test(key) && key.includes(user && `user-${user}`)).map((key) => localStorage.getItem(key) ?? "").join("");

/** Whether what leaves a room goes as a typing record (lib/data/draftRoomHold.ts), not as the list (roomLeave.ts). */
export const asRecords = () => RECORDS_TYPING;

/** Tabs of one person share its storage; the test's browser has no Web Locks, as on a plain http address. */
export async function tabs(...names: string[]) {
  const server = new NoteServer();
  setTabs(...names.map((name) => new Page(name, server, "ann")));
  return { server, pages };
}

/** mulberry32: the same seed, the same run. */
export function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
