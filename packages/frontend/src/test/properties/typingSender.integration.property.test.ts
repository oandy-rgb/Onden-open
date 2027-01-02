// @vitest-environment jsdom
// lib/data/typingSender.ts with the REAL write queue, typing record and backend (helpers/realBackendWorld.ts), sending turned on.
// Pages of one device type into a note with no live-editing room while another device saves it, the network drops and loses
// answers, and pages reload: at the end every word that was typed is in the note once, or with the person in the recovery panel.
//
// Needs the backend's database, as syncFaultSimulation does: DATABASE_URL naming a `…_test` one (ONDEN_DB_DRIVER=pglite works).
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n>.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

let WS = "";
let USER: { id: string; email: string; name: string } | null = null;
const ORIGIN = "http://localhost";
/** Whether a page opened now keeps typing records: one of the version before them did not. */
const build = vi.hoisted(() => ({ records: true }));
vi.mock("../../lib/data/typingDue", async (original) => ({ ...await original<typeof import("../../lib/data/typingDue")>(), get RECORDS_TYPING() { return build.records; } }));
vi.mock("../../../../backend/src/db", async (original) => ({ ...await original<Record<string, unknown>>(), getWorkspaceId: async () => WS }));
vi.mock("../../../../backend/src/auth", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (USER ? { user: USER } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
/** `failing`: how many of the next openings of a typing record fail; more than 100 stands for the record's code not being had at
 *  all, so a leaving page cannot keep anything for it either. `hanging`: as that, but the openings never answer. An opening's first
 *  step is its page's lock (the record's module itself cannot be mocked: two fetches of it at once can hand one the real module). */
const records = vi.hoisted(() => ({ failing: 0, hanging: false }));
vi.mock("../../lib/webLock", async (original) => {
  const real = await original<typeof import("../../lib/webLock")>();
  return {
    ...real,
    holdLockUntilReleased: (name: string, signal?: AbortSignal) => {
      if (name.startsWith("onden-typing-page:") && (records.failing > 0 || records.hanging)) {
        const leaving = new Error().stack!.includes("leavingBeforeOpen");
        if (leaving && (records.hanging || records.failing > 100)) throw new Error("no typing record");
        if (!leaving && records.hanging) return new Promise<() => void>(() => {});
        if (!leaving) { records.failing--; throw new Error("no typing record"); }
      }
      return real.holdLockUntilReleased(name, signal);
    },
  };
});

import { ChangeSet } from "@codemirror/state";
import { CLIENT_PROTOCOL, CLIENT_PROTOCOL_HEADER, NODE_MARKDOWN_MAX } from "@onden/markdown";
import type { TypingSession } from "../../lib/data/typingRecord";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { RealBackendWorld, type Fate } from "../helpers/realBackendWorld";
import { tabContext, type Tab } from "../helpers/tabWorld";

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = /^postgres(ql)?:\/\/[^/]*\/[^/?]*_test(\?.*)?$/.test(DATABASE_URL ?? "") && /localhost|127\.0\.0\.1/.test(DATABASE_URL ?? "");
const RUNS = process.env.PROPS_RUNS ? PROPS_RUNS : Math.min(PROPS_RUNS, 12);
const STEPS = 40;

type App = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
const backendPath = (file: string): string => fileURLToPath(new URL(`../../../../backend/src/${file}.ts`, import.meta.url));
const backend = <T,>(file: string): Promise<T> => import(/* @vite-ignore */ backendPath(file)) as Promise<T>;
let app: App | undefined;
let q: Query;
let w: RealBackendWorld;
let spaceId = "";
const realSetTimeout = globalThis.setTimeout;

beforeAll(async () => {
  if (!enabled) return;
  const db = await backend<{ q: Query; migrate: () => Promise<void> }>("db");
  q = db.q;
  if (process.env.ONDEN_DB_DRIVER === "pglite") {
    const { useMigrationSource } = await backend<{ useMigrationSource: (source: () => Promise<Array<{ version: string; sql: string }>>) => void }>("dbMigrations");
    const dbFile = backendPath("db").replace(/^\/@fs/, "");
    useMigrationSource(async () => {
      const [fs, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
      const dir = path.join(path.dirname(dbFile), "../db/migrations");
      const names = (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
      return Promise.all(names.map(async (name) => ({ version: name.replace(/\.sql$/, ""), sql: await fs.readFile(path.join(dir, name), "utf-8") })));
    });
    await db.migrate();
  }
  app = (await backend<{ app: App }>("app")).app;
  WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Typing sender', $1) RETURNING id::text`, [`typing-${randomUUID()}`])).rows[0]!.id;
  USER = { id: `user-${randomUUID()}`, email: `owner-${randomUUID()}@example.test`, name: "Owner" };
  const first = await direct("GET", "/api/bootstrap?bodies=none");
  if (first.status !== 200) throw new Error(`sign-in failed: ${first.status} ${first.text}`);
  spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
  w = new RealBackendWorld(app, { userId: USER.id, origin: ORIGIN });
  await (await import("sql.js")).default();
}, 120_000);
// (each test's world counts its keys from the start again, and the database would answer a key it has seen with the old answer)
// Only those counted keys (tabWorld randomUUID): other files run on the same database at the same time and need theirs.
const forgetKeys = async () => { await q(`DELETE FROM idempotency_keys WHERE key::text LIKE '00000000-0000-4000-8000-%'`); };
afterEach(async () => { build.records = true; records.failing = 0; records.hanging = false; if (w) w.uninstall(); if (enabled) await forgetKeys(); });
afterAll(async () => { if (enabled && app) await (await backend<{ pool: { end(): Promise<void> } }>("db")).pool.end().catch(() => {}); });

/** A request of the same account that does not go through a page: set-up, and the other device. */
async function direct(method: string, path: string, json?: unknown): Promise<{ status: number; text: string }> {
  const headers = { origin: ORIGIN, "X-Onden-Expected-User": USER!.id, [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL), ...(json !== undefined ? { "content-type": "application/json" } : {}) };
  const res = await app!.request(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  return { status: res.status, text: await res.text() };
}
const bodyOf = async (id: string): Promise<string> => (JSON.parse((await direct("GET", `/api/nodes/${id}`)).text) as { markdown: string }).markdown;
async function makeNote(markdown: string): Promise<string> {
  const id = randomUUID();
  const made = await direct("POST", "/api/nodes", { id, title: `n ${id.slice(0, 6)}`, markdown, space_id: spaceId });
  if (made.status !== 201) throw new Error(`no note: ${made.status} ${made.text}`);
  return id;
}

// ── pages ───────────────────────────────────────────────────────────────────

type Page = {
  tab: Tab;
  sender: typeof import("../../lib/data/typingSender").typingSender;
  record: typeof import("../../lib/data/typingRecord");
  editor?: { session: TypingSession; note: string; close: () => void };
};

/** Drive until `promise` settles: storage completes, the wire is answered with `fate`, time moves when nothing else can. */
async function drive<T>(promise: Promise<T>, fate: Fate | null = "deliver"): Promise<T> {
  let settled = false;
  let idle = 0;
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; i < 4000; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (settled) return promise;
    if (w.idb.io.length) { const item = w.idb.io.shift()!; tabContext.run(item.tab as Tab, item.run); continue; }
    const open = w.backend.inflight[0];
    if (open && fate) { await w.backend.respond(open, fate); idle = 0; continue; }
    if (++idle < 6) { await new Promise<void>((resolve) => realSetTimeout(resolve, 1)); continue; }
    idle = 0;
    await vi.advanceTimersByTimeAsync(1000);
  }
  throw new Error(`drive: the operation never finished\n${w.backend.log.slice(-30).join("\n")}`);
}
const inPage = <T,>(page: Page, run: () => Promise<T>): Promise<T | undefined> => w.start(page.tab, run);
const run = async <T,>(page: Page, step: () => Promise<T>): Promise<T> => (await drive(inPage(page, step)))!;
const flush = (page: Page) => run(page, () => page.tab.mods.writeQueue.flushPendingWrites());

let opened = 0;
/** `offline`: the page opens with no network. */
async function openPage({ offline = false } = {}): Promise<Page> {
  const tab = await w.createTab(`page${opened++}`, "devA");
  // (while this page is the newest: a module loaded later would be the newest page's)
  const record = await import("../../lib/data/typingRecord");
  const { typingSender } = await import("../../lib/data/typingSender");
  const page: Page = { tab, sender: typingSender, record };
  if (offline) tabContext.run(tab, () => tab.goOffline());
  const fate = offline ? "net" : "deliver";
  await drive(inPage(page, () => tab.mods.syncEngine.boot()), fate);
  await drive(inPage(page, () => tab.mods.writeQueue.flushPendingWrites()), fate);
  return page;
}

async function edit(page: Page, note: string, text?: string): Promise<void> {
  const session = await run(page, async () => page.record.openTyping(note, { text: text ?? await bodyOf(note), day: new Date().toISOString().slice(0, 10) }));
  const close = tabContext.run(page.tab, () => page.sender.editorOpened(note, { session, show: () => {} }));
  page.editor = { session, note, close };
}

/** `word` on a line of its own at the start of one of the editor's paragraphs. */
async function type(page: Page, word: string, at = 1): Promise<void> {
  const { session } = page.editor!;
  const text = session.text;
  const starts = [0, ...[...text.matchAll(/\n\n/g)].map((m) => m.index + 2)];
  const from = starts[Math.min(starts.length - 1, Math.floor(at * starts.length))]!;
  tabContext.run(page.tab, () => session.record(ChangeSet.of({ from, insert: `${word}\n\n` }, text.length)));
  await run(page, () => session.written());
}

const kill = (page: Page, commit = true) => w.kill(page.tab, commit, false);

const recovery = async (page: Page) => run(page, async () => {
  await page.tab.mods.writeRecovery.refreshRecoveryWrites();
  return page.tab.mods.writeRecovery.getRecoveryWrites();
});
const queued = (page: Page) => run(page, () => page.tab.mods.localDb.getPendingWrites());
const unsent = (page: Page) => run(page, () => page.record.unsentTypingNotes());
const count = (text: string, word: string) => text.split(word).length - 1;

function start(): void { w.install(); }

// ── fixed orders ────────────────────────────────────────────────────────────

describe.runIf(enabled)("sending recorded typing", () => {
  it("sends the words of a note nobody has open, once, and leaves nothing behind", async () => {
    start();
    // (long enough that an ordinary save would go out as a patch, which a save with `typing` cannot be)
    const note = await makeNote("start line\n\n".repeat(400));
    const first = await openPage();
    await edit(first, note);
    await type(first, "w-one");
    kill(first);
    const next = await openPage();
    expect(count(await bodyOf(note), "w-one")).toBe(1);
    expect(await queued(next)).toEqual([]);
    expect(await unsent(next)).toEqual([]);
    expect(await recovery(next)).toEqual([]);
  });

  it("keeps the queue's row for a page that is still there, without holding other notes back", async () => {
    start();
    const note = await makeNote("start\n");
    const writer = await openPage();
    await edit(writer, note);
    await type(writer, "w-live");
    const other = await openPage();
    await run(other, () => other.sender.queueDue());
    await flush(other);
    expect(count(await bodyOf(note), "w-live")).toBe(0);
    expect((await queued(other)).map((row) => row.path)).toEqual([`/api/nodes/${note}`]);
    const another = await makeNote("x\n");
    const sent = await run(other, () => other.tab.mods.writeQueue.submitWrite({ method: "PATCH", path: `/api/nodes/${another}`, body: JSON.stringify({ title: "renamed" }) }));
    expect(sent.status).toBe("accepted");
    await run(writer, () => writer.sender.noteTypingDue(note));
    await flush(writer);
    expect(count(await bodyOf(note), "w-live")).toBe(1);
    expect(await queued(writer)).toEqual([]);
  });

  it.each([
    ["a task added to it, then ticked", (note: string, made: string) => [
      { method: "POST" as const, path: `/api/nodes/${note}/tasks`, body: JSON.stringify({ id: made, title: "made" }) },
      { method: "PATCH" as const, path: `/api/tasks/${made}`, body: JSON.stringify({ status: "done" }) },
    ], async (made: string) => (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [made, "_task_status"])).rows[0]?.value, "done"],
    ["a copy of it, then renamed", (note: string, made: string) => [
      { method: "POST" as const, path: `/api/nodes/${note}/duplicate`, body: JSON.stringify({ id: made }) },
      { method: "PATCH" as const, path: `/api/nodes/${made}`, body: JSON.stringify({ title: "changed" }) },
    ], async (made: string) => (JSON.parse((await direct("GET", `/api/nodes/${made}`)).text) as { title: string }).title, "changed"],
  ])("does not let a write that needs a waiting one overtake it: %s", async (_name, requests, read, expected) => {
    start();
    const note = await makeNote("start\n");
    const writer = await openPage();
    await edit(writer, note);
    await type(writer, "w-held");
    const other = await openPage();
    await run(other, () => other.sender.queueDue());
    const made = randomUUID();
    // (a key of this run's own: the world's are counted from the start of each, and the database keeps the earlier answers)
    for (const request of requests(note, made)) await run(other, () => other.tab.mods.writeQueue.submitWrite({ ...request, idemKey: randomUUID() }));
    await flush(other);
    await run(writer, () => writer.sender.noteTypingDue(note));
    await flush(writer);
    await flush(other);
    expect(await recovery(other)).toEqual([]);
    expect(await read(made)).toBe(expected);
    expect(await queued(other)).toEqual([]);
  });

  it("sends typing after the note's create that is still waiting", async () => {
    start();
    const page = await openPage();
    const id = randomUUID();
    w.backend.down = true;
    await run(page, () => page.tab.mods.writeQueue.submitWrite({ method: "POST", path: "/api/nodes", body: JSON.stringify({ id, title: "new one", markdown: "made\n", space_id: spaceId }) }));
    await edit(page, id, "made\n");
    await type(page, "w-new");
    await run(page, () => page.sender.noteTypingDue(id));
    w.backend.down = false;
    await flush(page);
    await flush(page);
    expect(count(await bodyOf(id), "w-new")).toBe(1);
    expect(await queued(page)).toEqual([]);
    expect(await recovery(page)).toEqual([]);
  });

  it("does not send typing ahead of a create that is still on its way from the page", async () => {
    start();
    const page = await openPage();
    const id = randomUUID();
    await edit(page, id, "made\n");
    await type(page, "w-early");
    // the drain has the lane; the create is recorded behind it and is this page's to send
    const drained = inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites());
    const made = inPage(page, () => page.tab.mods.writeQueue.submitWrite({ method: "POST", path: "/api/nodes", body: JSON.stringify({ id, title: "new one", markdown: "made\n", space_id: spaceId }) }));
    await drive(Promise.all([drained, made]));
    await flush(page);
    expect(count(await bodyOf(id), "w-early")).toBe(1);
    expect(await recovery(page)).toEqual([]);
  });

  it("gives the words to the person when the note's create is refused", async () => {
    start();
    const page = await openPage();
    const id = randomUUID();
    w.backend.down = true;
    await run(page, () => page.tab.mods.writeQueue.submitWrite({ method: "POST", path: "/api/nodes", body: JSON.stringify({ id, title: "new one", markdown: "made\n", space_id: randomUUID() }) }));
    await edit(page, id, "made\n");
    await type(page, "w-orphan");
    await run(page, () => page.sender.noteTypingDue(id));
    w.backend.down = false;
    await flush(page);
    await flush(page);
    expect((await recovery(page)).some((entry) => entry.body?.includes("w-orphan"))).toBe(true);
    expect(await queued(page)).toEqual([]);
    expect(await unsent(page)).toEqual([]);
  });

  it("gives the words to the person when the note is gone", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "w-gone");
    expect((await direct("DELETE", `/api/nodes/${note}`)).status).toBe(200);
    await run(page, () => page.sender.noteTypingDue(note));
    await flush(page);
    expect((await recovery(page)).some((entry) => entry.body?.includes("w-gone"))).toBe(true);
    expect(await queued(page)).toEqual([]);
    expect(await unsent(page)).toEqual([]);
  });

  it("says on the card that words are partly in the note when the record can no longer be used", async () => {
    start();
    const note = await makeNote("start\n\nw-both\n");
    const page = await openPage();
    // (typed on a text the server never had: it cannot say what was meant)
    await edit(page, note, "never on the server\n");
    await type(page, "w-both");
    await run(page, () => page.sender.noteTypingDue(note));
    await flush(page);
    const [card, ...rest] = await recovery(page);
    expect(rest).toEqual([]);
    expect(card?.body).toContain("w-both");
    expect(tabContext.run(page.tab, () => page.tab.mods.writeRecovery.partlyInNote(card!))).toBe(true);
    expect(await queued(page)).toEqual([]);
  });

  it("sends once when the answer is lost", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "w-lost-answer");
    await drive(inPage(page, () => page.sender.noteTypingDue(note)), "lose");
    await drive(inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites()), "lose");
    expect(await queued(page)).toHaveLength(1);
    await flush(page);
    expect(count(await bodyOf(note), "w-lost-answer")).toBe(1);
    expect(await queued(page)).toEqual([]);
    expect(await recovery(page)).toEqual([]);
  });

  it("puts the words in recovery when the row is moved there as stuck", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "w-stuck");
    await drive(inPage(page, () => page.sender.noteTypingDue(note)), "503");
    for (let i = 0; i < 10; i++) await drive(inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites()), "503");
    await drive(inPage(page, () => page.tab.mods.writeQueue.moveStuckWritesToRecovery()), "503");
    expect((await recovery(page)).some((entry) => entry.body?.includes("w-stuck"))).toBe(true);
    expect(await queued(page)).toEqual([]);
    expect(await unsent(page)).toEqual([]);
  });

  it("gives the words to the person when the note would be too large", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, `w-large;${"x".repeat(NODE_MARKDOWN_MAX)}`);
    await run(page, () => page.sender.noteTypingDue(note));
    await flush(page);
    expect((await recovery(page)).some((entry) => entry.body?.includes("w-large;"))).toBe(true);
    expect(await bodyOf(note)).toBe("start\n");
    expect(await queued(page)).toEqual([]);
    expect(await unsent(page)).toEqual([]);
  });

  it("gives the words to the person when an earlier record they were typed on is lost", async () => {
    start();
    const note = await makeNote("start\n");
    const first = await openPage();
    await edit(first, note);
    await type(first, "w-earlier;");
    kill(first);
    w.backend.down = true;
    const second = await openPage();
    await edit(second, note, "start\n");
    await type(second, "w-later;");
    kill(second);
    const records = (w.idb as unknown as { databases: Map<string, { stores: Map<string, { value: { screen: string } }[]> }> }).databases.get("onden-typing")!.stores.get("records")!;
    for (let i = records.length - 1; i >= 0; i--) if (!records[i]!.value.screen.includes("w-later;")) records.splice(i, 1);
    w.backend.down = false;
    const last = await openPage();
    await flush(last);
    expect((await recovery(last)).some((entry) => entry.body?.includes("w-later;"))).toBe(true);
    expect(await bodyOf(note)).toBe("start\n");
    expect(await queued(last)).toEqual([]);
    expect(await unsent(last)).toEqual([]);
  });

  it("sends at once, with no queue row, on a page whose writes count on this device", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    const host = await import("../../lib/hostCapabilities");
    const real = host.hostCan;
    const spy = vi.spyOn(host, "hostCan").mockImplementation((name) => name === "deviceSync" || real(name));
    try {
      await edit(page, note);
      await type(page, "w-device;");
      await run(page, () => page.sender.noteTypingDue(note));
      expect(count(await bodyOf(note), "w-device;")).toBe(1);
      expect(await unsent(page)).toEqual([]);
    } finally { spy.mockRestore(); }
    expect(await queued(page)).toEqual([]);
  });

  // ── one note's trouble, and what waits for what ────────────────────────────

  /** A page that is open holds `note`'s words; `other` has queued the row for them and cannot send them. */
  async function heldByAnotherPage(word: string): Promise<{ note: string; writer: Page; other: Page }> {
    const note = await makeNote("start\n");
    const writer = await openPage();
    await edit(writer, note);
    await type(writer, word);
    const other = await openPage();
    await run(other, () => other.sender.queueDue());
    await flush(other);
    return { note, writer, other };
  }
  const titleOf = async (id: string): Promise<string> => (JSON.parse((await direct("GET", `/api/nodes/${id}`)).text) as { title: string }).title;
  const rename = (page: Page, id: string, title: string) => run(page, () => page.tab.mods.writeQueue.submitWrite({ method: "PATCH", path: `/api/nodes/${id}`, body: JSON.stringify({ title }), idemKey: randomUUID() }));

  it("keeps later writes of a note behind typing another page holds, in every drain", async () => {
    start();
    const { note, writer, other } = await heldByAnotherPage("w-ahead;");
    const another = await makeNote("x\n");
    expect((await rename(other, note, "later")).status).toBe("queued");
    await rename(other, another, "moved on");
    for (let i = 0; i < 3; i++) await flush(other);
    expect(await titleOf(note)).not.toBe("later");
    expect(await titleOf(another)).toBe("moved on");
    await run(writer, () => writer.sender.noteTypingDue(note));
    await flush(writer);
    await flush(writer);
    expect(await titleOf(note)).toBe("later");
    expect(count(await bodyOf(note), "w-ahead;")).toBe(1);
  });

  it("counts a send that gets nowhere as a failure, so it can become stuck", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "w-nowhere;");
    const real = app!.request.bind(app);
    const spy = vi.spyOn(app!, "request").mockImplementation(async (path, init) => {
      const typing = typeof init?.body === "string" && init.body.includes('"typing":');
      if (!typing) return real(path, init);
      const { writer } = (JSON.parse(init!.body as string) as { typing: { writer: string } }).typing;
      // an answer that never gets further than nothing
      return new Response(JSON.stringify({ markdown: "start\n", typing_taken: { writer, n: 0 } }), { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      await run(page, () => page.sender.noteTypingDue(note));
      await flush(page);
      expect((await queued(page)).map((row) => row.attempts > 0)).toEqual([true]);
    } finally { spy.mockRestore(); }
    await flush(page);
    expect(count(await bodyOf(note), "w-nowhere;")).toBe(1);
  });

  it("does not let a record the device cannot read hold up other notes", async () => {
    start();
    const note = await makeNote("start\n");
    const another = await makeNote("x\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "w-unread;");
    w.backend.down = true;
    await run(page, () => page.sender.noteTypingDue(note));
    await rename(page, another, "moved on");
    w.backend.down = false;
    const real = globalThis.indexedDB;
    vi.stubGlobal("indexedDB", { open: (name: string, version?: number) => {
      if (name !== "onden-typing") return real.open(name, version);
      const request = { onerror: null as null | (() => void), error: new DOMException("broken", "UnknownError") };
      queueMicrotask(() => request.onerror?.());
      return request;
    } });
    try {
      await flush(page);
      expect(await titleOf(another)).toBe("moved on");
      expect((await queued(page)).map((row) => row.path)).toEqual([`/api/nodes/${note}`]);
    } finally { vi.stubGlobal("indexedDB", real); }
    await flush(page);
    expect(count(await bodyOf(note), "w-unread;")).toBe(1);
  });

  it("goes on to the next note when one fails, on a page whose writes count on this device", async () => {
    start();
    const notes = [await makeNote("a\n"), await makeNote("b\n")];
    const writer = await openPage();
    for (const [i, note] of notes.entries()) {
      await edit(writer, note);
      await type(writer, `w-two${i};`);
    }
    kill(writer);
    w.backend.down = true;
    const page = await openPage();
    const host = await import("../../lib/hostCapabilities");
    const real = host.hostCan;
    const spy = vi.spyOn(host, "hostCan").mockImplementation((name) => name === "deviceSync" || real(name));
    try {
      w.backend.down = false;
      // the first note's save is answered by a proxy, the rest reach the server
      let answered = 0;
      const drain = async () => {
        let settled = false;
        inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites())!.finally(() => { settled = true; });
        for (let i = 0; i < 4000 && !settled; i++) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (w.idb.io.length) { const item = w.idb.io.shift()!; tabContext.run(item.tab as Tab, item.run); continue; }
          const open = w.backend.inflight[0];
          if (open) await w.backend.respond(open, open.method === "PATCH" && answered++ === 0 ? "503" : "deliver");
          else await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
        }
      };
      const arrived = async () => (await Promise.all(notes.map(bodyOf))).filter((body) => body.includes("w-two")).length;
      await drain();
      expect(await arrived()).toBe(1);
      // and the one that failed is tried again by itself
      await vi.advanceTimersByTimeAsync(120_000);
      for (let i = 0; i < 2000 && (await arrived()) < 2; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (w.idb.io.length) { const item = w.idb.io.shift()!; tabContext.run(item.tab as Tab, item.run); continue; }
        const open = w.backend.inflight[0];
        if (open) await w.backend.respond(open, "deliver");
        else await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
      }
      expect(await arrived()).toBe(2);
    } finally { spy.mockRestore(); }
  });

  it("shows the tasks the server read out of typed lines, without waiting for a sync", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note);
    await type(page, "- [ ] w-task {task}");
    await run(page, () => page.sender.noteTypingDue(note));
    await flush(page);
    const tasks = tabContext.run(page.tab, () => page.tab.mods.appStore.getAppState().data.tasks);
    expect(tasks.filter((task) => task.node_id === note)).toHaveLength(1);
  });

  it("keeps one recovery card, with the last words, when more is typed while the words are being given up", async () => {
    start();
    const note = await makeNote("start\n");
    const page = await openPage();
    await edit(page, note, "never on the server\n");
    await type(page, "w-first;");
    await run(page, () => page.sender.noteTypingDue(note));
    const sending = inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites());
    // the save is refused; while the note is read to make the card, the person types on
    let typed = false;
    let settled = false;
    sending.finally(() => { settled = true; });
    for (let i = 0; i < 4000 && !settled; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (w.idb.io.length) { const item = w.idb.io.shift()!; tabContext.run(item.tab as Tab, item.run); continue; }
      const open = w.backend.inflight[0];
      if (!open) { await new Promise<void>((resolve) => realSetTimeout(resolve, 1)); continue; }
      if (!typed && open.method === "GET" && open.path === `/api/nodes/${note}`) {
        typed = true;
        const { session } = page.editor!;
        tabContext.run(page.tab, () => session.record(ChangeSet.of({ from: session.text.indexOf("w-first;") + "w-first;".length, insert: "w-second;" }, session.text.length)));
      }
      await w.backend.respond(open, "deliver");
    }
    await flush(page);
    expect(typed).toBe(true);
    const cards = await recovery(page);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.body).toContain("w-first;");
    expect(cards[0]?.body).toContain("w-second;");
    expect(await unsent(page)).toEqual([]);
  });

  // "rejected:" is the id of a card the local database holds; before that, this browser's storage alone holds it
  it.each([["in browser storage", ""], ["in the local database", "rejected:"]])("keeps the words and one card when the page closes as soon as the card is %s", async (_where, id) => {
    start();
    const note = await makeNote("start\n");
    const first = await openPage();
    await edit(first, note, "never on the server\n");
    await type(first, "w-closing");
    kill(first);
    // the next page sends the record, is refused, and closes once the card is there
    const tab = await w.createTab("closing", "devA");
    const writeRecovery = tab.mods.writeRecovery;
    void w.start(tab, () => tab.mods.syncEngine.boot()).then(() => w.start(tab, () => tab.mods.writeQueue.flushPendingWrites()));
    let stored = false;
    for (let i = 0; i < 4000 && !stored; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      stored = tabContext.run(tab, () => writeRecovery.getRecoveryWrites().some((card) => card.id.startsWith(id) && !!card.body?.includes("w-closing")));
      if (stored) break;
      if (w.idb.io.length) { const item = w.idb.io.shift()!; tabContext.run(item.tab as Tab, item.run); continue; }
      const open = w.backend.inflight[0];
      if (open) { await w.backend.respond(open, "deliver"); continue; }
      await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
      if (i % 10 === 9) await vi.advanceTimersByTimeAsync(1000);
    }
    expect(stored).toBe(true);
    w.kill(tab, true, false);
    const next = await openPage();
    await flush(next);
    const cards = await recovery(next);
    expect(cards.filter((card) => card.body?.includes("w-closing")), JSON.stringify(cards)).toHaveLength(1);
    expect(await unsent(next)).toEqual([]);
    expect(await queued(next)).toEqual([]);
  });

  it("takes the next words after the server saved a whole screen and merged it with another device's", async () => {
    start();
    const note = await makeNote("start\n\nmiddle\n\nend\n");
    const day = new Date().toISOString().slice(0, 10);
    const base = await bodyOf(note);
    await direct("PATCH", `/api/nodes/${note}`, { markdown: `${base}\nfrom elsewhere\n`, base_markdown: base });
    // a record that does not draw its screen: the server saves the screen whole, on the base, and says nothing of how far it got
    const screen = base.replace("start", "start w-whole;");
    const first = randomUUID();
    const whole = await direct("PATCH", `/api/nodes/${note}`, { markdown: screen, base_markdown: base, typing: { writer: first, record: { base, heads: [], edits: [], born: { [first]: day } }, after: [] } });
    expect(whole.status, whole.text).toBe(200);
    expect(JSON.parse(whole.text)).not.toHaveProperty("typing_taken");
    expect(await bodyOf(note)).not.toBe(screen);
    // the page's next record starts on the screen it sent, which is no version of the note unless the server kept it
    const second = randomUUID();
    const next = screen.replace("middle", "middle w-next;");
    const edits = [{ id: `${second}:1`, parents: [] as string[], ops: [[screen.indexOf("middle") + "middle".length, 0, " w-next;"]] }];
    const after = await direct("PATCH", `/api/nodes/${note}`, { markdown: next, base_markdown: screen, typing: { writer: second, record: { base: screen, heads: [], edits, born: { [second]: day } }, after: [] } });
    expect(after.status, after.text).toBe(200);
    const body = await bodyOf(note);
    for (const word of ["w-whole;", "w-next;", "from elsewhere"]) expect(count(body, word), body).toBe(1);
  });

  // ── random orders ─────────────────────────────────────────────────────────

  it("in any order of typing, another device saving, a bad network, reloads and two pages, every word arrives once or reaches the person", async () => {
    const tally = { typed: 0, lost: 0, dropped: 0, reloads: 0, others: 0, trashed: 0, kept: 0 };
    for (let round = 0; round < RUNS; round++) {
      const seed = PROPS_SEED + round;
      // Rounds next to each other must not start alike: their first numbers would be nearly the same one.
      let state = (Math.imul(seed, 0x9e3779b1) >>> 0) || 1;
      const below = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
      const trace: string[] = [];
      start();
      const note = await makeNote("p0\n\np1\n\np2\n");
      const typed: string[] = [];
      let pages: Page[] = [await openPage()];
      await edit(pages[0]!, note);
      let words = 0;
      /** Every fourth round the other device trashes the note part-way: what is not in it then reaches the person. Fixed, not drawn:
       *  a draw of seeds next to each other can leave a whole run without one. */
      const trashedAt = round % 4 === 1 ? 10 + below(STEPS - 10) : -1;
      let trashed = false;
      for (let step = 0; step < STEPS; step++) {
        const page = pages[below(pages.length)]!;
        const act = below(10);
        if (step === trashedAt) {
          trace.push("trash");
          await direct("DELETE", `/api/nodes/${note}`);
          trashed = true;
          tally.trashed++;
        }
        if (act < 3 && page.editor) {
          const word = `w${round}x${++words};`;
          trace.push(`type ${word} ${page.tab.name}`);
          await type(page, word, below(100) / 100);
          typed.push(word);
          tally.typed++;
          inPage(page, () => page.sender.noteTypingDue(note));
        } else if (act < 6) {
          const fate = (["deliver", "deliver", "deliver", "net", "lose", "503"] as const)[below(6)]!;
          await w.pump(40, below(1000));
          const open = w.backend.inflight[0];
          if (open) {
            trace.push(`${fate} ${open.method}`);
            if (fate === "lose") tally.lost++;
            if (fate === "net") tally.dropped++;
            await w.backend.respond(open, fate);
          }
          await w.pump(1 + below(40), below(1000));
          await vi.advanceTimersByTimeAsync(below(3) === 0 ? 3000 : 0);
        } else if (act === 6) {
          trace.push(`flush ${page.tab.name}`);
          inPage(page, () => page.tab.mods.writeQueue.flushPendingWrites());
          await w.pump(1 + below(20), below(1000));
        } else if (act === 7 && !trashed) {
          // another device adds a paragraph of its own at the end
          const base = await bodyOf(note);
          const other = `other${step}`;
          trace.push(`remote ${other}`);
          await direct("PATCH", `/api/nodes/${note}`, { markdown: `${base}\n${other}\n`, base_markdown: base });
          tally.others++;
        } else if (act === 8) {
          trace.push(`reload ${page.tab.name}`);
          tally.reloads++;
          kill(page, below(2) === 0);
          pages = pages.filter((p) => p !== page);
          const next = await openPage();
          if (!trashed && below(2)) await edit(next, note);
          pages.push(next);
        } else if (pages.length < 2 && !trashed) {
          trace.push("second page");
          const next = await openPage();
          await edit(next, note);
          pages.push(next);
        }
      }
      // settle: every page goes, the network is fine, a new page sends what is left
      for (const page of pages) kill(page);
      const last = await openPage();
      for (let i = 0; i < 6; i++) await flush(last);
      const why = `seed ${seed}\n${trace.join("\n")}\n${w.backend.log.slice(-40).join("\n")}`;
      const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown;
      const cards = await recovery(last);
      const conflicts = JSON.stringify((await q(`SELECT payload FROM domain_events WHERE workspace_id = $1 AND event_type = 'BODY_CONFLICT' AND target_id = $2`, [WS, note])).rows);
      tally.kept += cards.length;
      for (const word of typed) {
        const times = count(body, word);
        expect(times, `${word} twice: ${body}\n${why}`).toBeLessThanOrEqual(1);
        expect(times === 1 || cards.some((card) => card.body?.includes(word)) || conflicts.includes(word), `${word} is nowhere: ${body}\n${why}`).toBe(true);
      }
      expect(await queued(last), why).toEqual([]);
      expect(await unsent(last), why).toEqual([]);
      w.uninstall();
    }
    process.stdout.write(`[typing-sender] ${JSON.stringify(tally)}\n`);
    expect(tally.typed).toBeGreaterThan(RUNS);
  }, 600_000);
});

// ── through the editor's draft (draftActions.ts, draftTyping.ts) ────────────

type EditorPage = Page & { drafts: typeof import("../../lib/data/draftActions") & typeof import("../../lib/data/draftRewrite"); rooms: typeof import("../../lib/data/draftRoomHold"); writers: typeof import("../../lib/data/domainWriters") };

async function editorPage(options?: { offline: boolean }): Promise<EditorPage> {
  const page = await openPage(options);
  const drafts = { ...await import("../../lib/data/draftActions"), ...await import("../../lib/data/draftRewrite") };
  const rooms = await import("../../lib/data/draftRoomHold");
  const writers = await import("../../lib/data/domainWriters");
  const { onPageHide } = await import("../../lib/pageHide");
  // (the editor's own save on leaving, useOverviewMode: registered once an editor opens, so after the listeners the modules set as they load)
  tabContext.run(page.tab, () => onPageHide(() => { void drafts.flushPendingSave({ keepalive: true }); }));
  return { ...page, drafts, rooms, writers };
}
const nodeOn = async (_page: EditorPage, note: string) => ({ ...JSON.parse((await direct("GET", `/api/nodes/${note}`)).text), id: note });
/** The page opens the note's editor, on the note as the server has it (or as this page last read it: `markdown`). */
async function show(page: EditorPage, note: string, markdown?: string): Promise<void> {
  const node = await nodeOn(page, note);
  await run(page, async () => {
    const { setData } = page.tab.mods.appStore;
    const row = { ...node, ...(markdown === undefined ? {} : { markdown }) };
    setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), row] }));
    page.drafts.resetDraftForNode(row);
  });
}
const onScreen = (page: EditorPage, note: string) => tabContext.run(page.tab, () => page.drafts.readOverviewDraft(note)!.markdown);
const status = (page: EditorPage) => tabContext.run(page.tab, () => page.tab.mods.appStore.getAppState().saveStatus);
/** A key press: the whole text of the editor, with `word` on a new line after what it shows. */
const press = (page: EditorPage, note: string, word: string) =>
  tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: `${page.drafts.readOverviewDraft(note)!.markdown}\n\n${word}` }));
const settle = (page: EditorPage, note: string, fate: Fate = "deliver") => drive(inPage(page, () => page.drafts.settleNoteSaves(note)), fate);
/** Time passes, with every request answered by `fate`, until the page is quiet. */
const rest = (page: EditorPage, fate: Fate = "deliver") => drive(inPage(page, () => new Promise<void>((resolve) => setTimeout(resolve, 30_000))), fate);
const bodyWrites = () => w.backend.log.filter((line) => / sends PATCH \/api\/nodes\//.test(line));

describe.runIf(enabled)("the editor with recorded typing", () => {
  it("sends the body and the title as two writes, and says saved", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    press(page, note, "w-body");
    tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { title: "named" }));
    expect(status(page)).toBe("unsaved");
    await rest(page);
    expect(count(await bodyOf(note), "w-body")).toBe(1);
    expect(JSON.parse((await direct("GET", `/api/nodes/${note}`)).text).title).toBe("named");
    expect(bodyWrites().filter((line) => line.includes("title")).every((line) => !line.includes("markdown"))).toBe(true);
    expect(status(page)).toBe("saved");
    expect(await queued(page)).toEqual([]);
    expect(await recovery(page)).toEqual([]);
  });

  it("holds each word once after typing offline, two reloads and more of the same paragraph", async () => {
    start();
    const note = await makeNote("start");
    let page = await editorPage();
    await show(page, note);
    for (const word of ["w-one", "w-two", "w-three"]) {
      tabContext.run(page.tab, () => page.tab.goOffline());
      press(page, note, word);
      await rest(page, "net");
      expect(status(page)).toBe("queued");
      expect(onScreen(page, note)).toContain(word);
      kill(page);
      page = await editorPage({ offline: true });
      await show(page, note, "start");
      await rest(page, "net");
      expect(onScreen(page, note)).toContain(word);
    }
    page.tab.goOnline();
    await rest(page);
    await flush(page);
    const body = await bodyOf(note);
    for (const word of ["w-one", "w-two", "w-three"]) expect(count(body, word)).toBe(1);
    expect(onScreen(page, note)).toBe(body);
    expect(await recovery(page)).toEqual([]);
    expect(await queued(page)).toEqual([]);
  });

  /** The note opened from what the device has of it: its row, with the waiting saves drawn on it. */
  const showStored = async (page: EditorPage, note: string) => {
    const row = await run(page, async () => page.tab.mods.appStore.getNode(note));
    if (!row) throw new Error("the device does not have the note");
    await run(page, async () => { page.drafts.resetDraftForNode(row); });
  };
  it.each([
    ["the saves go through", "deliver"],
    ["the answer of the first save is lost", "lose"],
  ] as const)("holds every word once when the page before did not keep records and left its saves in the queue: %s", async (_what, first) => {
    start();
    const note = await makeNote("start");
    build.records = false;
    let page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.tab.goOffline());
    for (const word of ["w-saved", "w-again"]) {
      press(page, note, word);
      await rest(page, "net");
    }
    press(page, note, "w-typing"); // (its save is not made yet: only the row of typed text has it)
    await vi.advanceTimersByTimeAsync(400);
    expect((await queued(page)).length).toBe(3);
    kill(page);
    // (what the earlier build leaves: saves of the whole text, no row that asks a record)
    build.records = true;
    page = await editorPage({ offline: true });
    const left = await queued(page);
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((row) => (row.body ?? "").includes("base_markdown"))).toBe(true);
    await direct("PATCH", `/api/nodes/${note}`, { markdown: "w-other\n\nstart", base_markdown: "start" });
    for (const word of ["w-new", "w-last"]) {
      await showStored(page, note);
      expect(onScreen(page, note)).toContain("w-typing");
      press(page, note, word);
      await rest(page, "net");
      kill(page);
      page = await editorPage({ offline: true });
    }
    page.tab.goOnline();
    await rest(page, first);
    await rest(page);
    await flush(page);
    const body = await bodyOf(note);
    for (const word of ["w-saved", "w-again", "w-typing", "w-new", "w-last", "w-other", "start"]) expect([word, count(body, word)]).toEqual([word, 1]);
    expect(await unsent(page)).toEqual([]);
    expect(await recovery(page)).toEqual([]);
    expect(await queued(page)).toEqual([]);
  });

  it("holds the words once when the answer is lost and the page reloads and types on", async () => {
    start();
    const note = await makeNote("start");
    let page = await editorPage();
    await show(page, note);
    press(page, note, "w-lost");
    await rest(page, "lose");
    expect(count(await bodyOf(note), "w-lost")).toBe(1);
    kill(page);
    page = await editorPage();
    await show(page, note);
    await rest(page);
    press(page, note, "w-after");
    await rest(page);
    const body = await bodyOf(note);
    expect([count(body, "w-lost"), count(body, "w-after")]).toEqual([1, 1]);
    expect(await recovery(page)).toEqual([]);
  });

  it("follows the server again once another tab sent the words an earlier page of this one left", async () => {
    start();
    const note = await makeNote("start");
    const first = await editorPage();
    await show(first, note);
    tabContext.run(first.tab, () => first.tab.goOffline());
    press(first, note, "w-one");
    await rest(first, "net");
    kill(first);
    // the tab reloads offline: it shows the words of the page before, and sends nothing
    const reloaded = await editorPage({ offline: true });
    await show(reloaded, note);
    await rest(reloaded, "net");
    expect(onScreen(reloaded, note)).toContain("w-one");
    // the tab beside it sends them, and types on
    const other = await editorPage();
    await show(other, note);
    await rest(other);
    press(other, note, "w-two");
    await rest(other);
    const body = await bodyOf(note);
    expect([count(body, "w-one"), count(body, "w-two")]).toEqual([1, 1]);
    // back online, the reloaded tab only looks: it shows what the server has
    reloaded.tab.goOnline();
    await rest(reloaded);
    await run(reloaded, () => reloaded.tab.mods.syncEngine.sync());
    // (what the editor's host does when the note's row changes: OverviewEditorHost)
    await run(reloaded, async () => reloaded.drafts.applyRemoteNode(reloaded.tab.mods.appStore.getNode(note) ?? null));
    await rest(reloaded);
    expect(onScreen(reloaded, note)).toBe(body);
    expect(await recovery(reloaded)).toEqual([]);
  });

  it("records what is typed before the record is open", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-first" }));
    await rest(page);
    expect(count(await bodyOf(note), "w-first")).toBe(1);
  });

  it("shows another device's words only once its own are taken, and keeps both", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.tab.goOffline());
    press(page, note, "w-mine");
    await rest(page, "net");
    const theirs = await direct("PATCH", `/api/nodes/${note}`, { markdown: "w-theirs\n\nstart", base_markdown: "start" });
    expect(theirs.status).toBe(200);
    expect(onScreen(page, note)).toBe("start\n\nw-mine");
    page.tab.goOnline();
    await rest(page);
    await flush(page);
    const body = await bodyOf(note);
    expect([count(body, "w-theirs"), count(body, "w-mine")]).toEqual([1, 1]);
    expect(onScreen(page, note)).toBe(body);
    // and the next words go onto the text now shown
    press(page, note, "w-next");
    await rest(page);
    const after = await bodyOf(note);
    expect([count(after, "w-theirs"), count(after, "w-mine"), count(after, "w-next")]).toEqual([1, 1, 1]);
    expect(await recovery(page)).toEqual([]);
  });

  it("gives the words to the person when the note is gone, and offers no retry: nothing of them is left to send", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    expect((await direct("DELETE", `/api/nodes/${note}`)).status).toBe(200);
    press(page, note, "w-gone");
    expect(await settle(page, note)).toBe(false);
    await rest(page);
    expect(status(page)).toBe("saved");
    expect((await recovery(page)).some((card) => card.body?.includes("w-gone"))).toBe(true);
    // (only the call that learned of the refusal answers no)
    expect(await settle(page, note)).toBe(true);
  });

  /** A note whose typed words the server refused (too long): they are in recovery, and the editor shows the server's text. */
  const refusedBody = async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    press(page, note, `w-refused;${"x".repeat(NODE_MARKDOWN_MAX)}`);
    await rest(page);
    expect(onScreen(page, note)).toBe("start");
    expect(await hasCard(page)).toBe(true);
    return { note, page };
  };
  const hasCard = async (page: Page) => (await recovery(page)).some((card) => card.body?.includes("w-refused;"));

  it("signs out once refused words are in recovery, and the card is there after signing out", async () => {
    const { page } = await refusedBody();
    const { signOutOfAccount, pageLifecycle } = await import("../../lib/signOut");
    const { authClient } = await import("../../lib/auth-client");
    vi.spyOn(authClient, "signOut").mockResolvedValue({ data: null, error: null });
    const reload = vi.spyOn(pageLifecycle, "reload").mockImplementation(() => {});
    await run(page, async () => signOutOfAccount());
    expect(reload).toHaveBeenCalled();
    kill(page);
    expect(await hasCard(await editorPage())).toBe(true);
  });

  it("restores a version once refused words are in recovery", async () => {
    const { note, page } = await refusedBody();
    const restore = vi.fn(async () => {});
    expect(await run(page, () => page.drafts.restoreOverviewDraft(note, restore))).toBe(true);
    expect(restore).toHaveBeenCalled();
    expect(await hasCard(page)).toBe(true);
  });

  it("is safe to reload once refused words are in recovery", async () => {
    const { page } = await refusedBody();
    expect((await run(page, () => page.drafts.prepareEditorForReload())).kind).toBe("safe");
  });

  it("still stops sign-out for a refused title, which is not all in recovery", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { title: "t".repeat(501) }));
    await rest(page);
    expect(status(page)).toBe("rejected");
    expect(await run(page, () => page.drafts.prepareEditorForExit())).toBe(false);
  });

  it("is safe to reload and to sign out offline, and the words come back", async () => {
    start();
    const note = await makeNote("start");
    let page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.tab.goOffline());
    press(page, note, "w-kept");
    expect((await drive(inPage(page, () => page.drafts.prepareEditorForReload()), "net"))!.kind).toBe("safe");
    expect(await drive(inPage(page, () => page.drafts.prepareEditorForExit()), "net")).toBe(true);
    kill(page);
    page = await editorPage();
    await flush(page);
    expect(count(await bodyOf(note), "w-kept")).toBe(1);
    expect(await recovery(page)).toEqual([]);
  });

  it("sends the words before a delete that follows them", async () => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await show(page, note);
    press(page, note, "w-before");
    await run(page, async () => {
      page.drafts.sendNoteEditsNow(note);
      await page.tab.mods.writeQueue.submitWrite({ method: "DELETE", path: `/api/nodes/${note}`, body: null, idemKey: randomUUID() });
    });
    await rest(page);
    await flush(page);
    const sent = w.backend.log.filter((line) => line.includes(` sends `) && line.includes(note));
    expect(sent.findIndex((line) => line.includes("w-before"))).toBeGreaterThanOrEqual(0);
    expect(sent.findIndex((line) => line.includes("w-before"))).toBeLessThan(sent.findIndex((line) => line.includes("sends DELETE")));
    expect(await recovery(page)).toEqual([]);
  });

  it("sends the words of an editor that closes before its save is due", async () => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await show(page, note);
    press(page, note, "w-left");
    await show(page, other);
    await rest(page);
    await flush(page);
    expect(count(await bodyOf(note), "w-left")).toBe(1);
    expect(await queued(page)).toEqual([]);
  });

  // ── leaving, rooms, rewrites ─────────────────────────────────────────────

  /** Both kinds of page: one that queues writes, and one whose writes count on this device. */
  const KINDS = [["a web page", false], ["a page whose writes count on this device", true]] as const;
  async function asKind(device: boolean, body: () => Promise<void>): Promise<void> {
    const host = await import("../../lib/hostCapabilities");
    const real = host.hostCan;
    const spy = device ? vi.spyOn(host, "hostCan").mockImplementation((name) => name === "deviceSync" || real(name)) : null;
    try { await body(); } finally { spy?.mockRestore(); }
  }
  const rowOn = (page: EditorPage, note: string) => tabContext.run(page.tab, () => page.tab.mods.appStore.getNode(note)?.markdown ?? "");
  const unsentCards = async (page: EditorPage) => (await recovery(page)).map((card) => card.body);

  it.each(KINDS)("sends what is typed after leaving a note and coming straight back: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, note);
      press(page, note, "w-one");
      // away and back in one go, before anything of the first record's closing has happened
      const rows = [await nodeOn(page, other), await nodeOn(page, note)];
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== other), rows[0]] }));
        page.drafts.resetDraftForNode(rows[0]);
        page.drafts.resetDraftForNode({ ...rows[1], markdown: rowOn(page, note) });
      });
      press(page, note, "w-two");
      await rest(page);
      await flush(page);
      const body = await bodyOf(note);
      expect([count(body, "w-one"), count(body, "w-two")], body).toEqual([1, 1]);
      expect(status(page)).toBe("saved");
    });
  });

  it.each(KINDS)("keeps what was typed before the record opened through leaving and coming back: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, other);
      const rows = [await nodeOn(page, note), await nodeOn(page, other)];
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), rows[0]] }));
        page.drafts.resetDraftForNode(rows[0]);
        page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-early" });
        page.drafts.resetDraftForNode(rows[1]);
        page.drafts.resetDraftForNode(rows[0]);
      });
      expect(onScreen(page, note)).toContain("w-early");
      await rest(page);
      expect(onScreen(page, note)).toContain("w-early");
      press(page, note, "w-next");
      await rest(page);
      await flush(page);
      const body = await bodyOf(note);
      expect([count(body, "w-early"), count(body, "w-next")], body).toEqual([1, 1]);
    });
  });

  it.each(KINDS)("keeps what was typed when the page leaves before the record is open: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    await asKind(device, async () => {
      let page = await editorPage();
      const row = await nodeOn(page, note);
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes, row] }));
        page.drafts.resetDraftForNode(row);
      });
      // (a key comes a moment after the editor, the record's storage has not answered yet)
      await new Promise<void>((resolve) => setImmediate(resolve));
      press(page, note, "w-quick");
      page.tab.fire("pagehide");
      kill(page);
      page = await editorPage();
      await flush(page);
      expect(count(await bodyOf(note), "w-quick")).toBe(1);
    });
  });

  // (the editor counts "\r\n" as one line break; what is recorded has to be on the server's own bytes, or it is refused)
  it.each(KINDS.flatMap(([kind, device]) => [["at once", false], ["after a key has got going", true]].map(([when, moment]) => [`${when as string}, ${kind}`, device, moment as boolean] as const)))(
    "keeps what was typed into a note with Windows line breaks when the page leaves before the record is open: %s", async (_kind, device, moment) => {
      start();
      const note = await makeNote("a1;\r\na2;\r\na3;");
      await asKind(device, async () => {
        let page = await editorPage();
        const row = await nodeOn(page, note);
        tabContext.run(page.tab, () => {
          page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes, row] }));
          page.drafts.resetDraftForNode(row);
        });
        if (moment) await new Promise<void>((resolve) => setImmediate(resolve));
        press(page, note, "w-quick");
        page.tab.fire("pagehide");
        kill(page);
        page = await editorPage();
        await flush(page);
        await rest(page);
        expect(await recovery(page)).toEqual([]);
        const body = await bodyOf(note);
        expect(count(body, "w-quick"), body).toBe(1);
        // (with no record started yet the words go by an ordinary save, which writes the editor's line breaks, as any does)
        expect(body.replaceAll("\r\n", "\n")).toContain("a1;\na2;\na3;");
        if (moment) expect(body).toContain("a1;\r\na2;\r\na3;");
      });
    });

  it.each(KINDS)("keeps both when an earlier page's words wait and the next leaves before its record is open, on Windows line breaks: %s", async (_kind, device) => {
    start();
    const note = await makeNote("a1;\r\na2;");
    await asKind(device, async () => {
      let page = await editorPage();
      await show(page, note);
      tabContext.run(page.tab, () => page.tab.goOffline());
      press(page, note, "w-old");
      await rest(page, "net");
      kill(page);
      page = await editorPage({ offline: true });
      const row = { ...await nodeOn(page, note) };
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), row] }));
        page.drafts.resetDraftForNode(row);
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      press(page, note, "w-quick");
      page.tab.fire("pagehide");
      kill(page);
      page = await editorPage();
      await flush(page);
      await rest(page);
      expect(await recovery(page)).toEqual([]);
      const body = await bodyOf(note);
      expect([count(body, "w-old"), count(body, "w-quick")], body).toEqual([1, 1]);
    });
  });

  // (the last editor's record has not even started: its words go by the draft's own save, which carries the earlier editors' too)
  it.each(KINDS.flatMap(([kind, device]) => [1, 2, 3].map((times) => [`${times} times, ${kind}`, device, times] as const)))(
    "holds every word once when the note is left and opened again and the page goes at the same moment as the key: %s", async (_kind, device, times) => {
      start();
      const note = await makeNote("start");
      const other = await makeNote("other");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, note);
        await rest(page);
        press(page, note, "w0;");
        for (let i = 1; i <= times; i++) {
          for (const to of [other, note]) {
            const row = { ...await nodeOn(page, to), ...(to === note ? { markdown: rowOn(page, note) } : {}) };
            tabContext.run(page.tab, () => page.drafts.resetDraftForNode(row));
          }
          press(page, note, `w${i};`);
          if (i < times) await new Promise<void>((resolve) => setImmediate(resolve));
        }
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page, false);
        page = await editorPage();
        await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        expect(await recovery(page)).toEqual([]);
        expect(Array.from({ length: times + 1 }, (_, i) => count(body, `w${i};`)), body).toEqual(Array(times + 1).fill(1));
      });
    });

  // (the record never opens; the later editor is built on another text than the one the earlier words were typed on)
  it.each(KINDS.flatMap(([kind, device]) => [["another device's text", false], ["a room that ends unstored", true]].map(([then, room]) => [`${then as string}, ${kind}`, device, room as boolean] as const)))(
    "keeps the words typed before a record that never opens, when the note comes back and then takes %s", async (_kind, device, room) => {
      start();
      const note = await makeNote("start");
      const other = await makeNote("other");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, other);
        const rows = [await nodeOn(page, note), await nodeOn(page, other)];
        await direct("PATCH", `/api/nodes/${note}`, { markdown: "w-theirs\n\nstart", base_markdown: "start" });
        const theirs = await nodeOn(page, note);
        records.failing = 1000;
        tabContext.run(page.tab, () => {
          const { setData } = page.tab.mods.appStore;
          setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), rows[0]] }));
          page.drafts.resetDraftForNode(rows[0]);
          page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-early" });
          page.drafts.resetDraftForNode(rows[1]);
          page.drafts.resetDraftForNode(rows[0]);
          if (room) {
            const hold = page.rooms.holdNoteForRoom(note)!;
            page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-early\n\nw-room" });
            hold.release({ stored: false, base: "start" });
          } else {
            setData((state) => ({ ...state, nodes: state.nodes.map((n) => (n.id === note ? theirs : n)) }));
            page.drafts.applyRemoteNode(theirs);
          }
        });
        await rest(page);
        for (let i = 0; i < 3; i++) await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        const cards = JSON.stringify(await unsentCards(page));
        for (const word of room ? ["w-theirs", "w-early", "w-room"] : ["w-theirs", "w-early"]) {
          expect(count(body, word) + (cards.includes(word) ? 1 : 0), `${word}: ${body} ${cards}`).toBe(1);
        }
        records.failing = 0;
        kill(page);
        page = await editorPage();
        await flush(page);
        await rest(page);
        expect(count(await bodyOf(note), "w-early"), await bodyOf(note)).toBeLessThanOrEqual(1);
      });
    });

  // (the record never opens, the draft's own save has the first words, and the page goes before that save is answered)
  it.each(KINDS.flatMap(([kind, device]) => [["line breaks", "\n"], ["Windows line breaks", "\r\n"]].map(([name, eol]) => [`${name}, ${kind}`, device, eol!] as const)))(
    "keeps what is typed after the draft takes over from a record that fails to open, when the page then leaves, on %s", async (_kind, device, eol) => {
      start();
      const note = await makeNote(["a1;", "start", "a3;"].join(eol + eol));
      await asKind(device, async () => {
        let page = await editorPage();
        const row = await nodeOn(page, note);
        records.failing = 50;
        const type = (from: string, to: string) => tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: page.drafts.readOverviewDraft(note)!.markdown.replaceAll("\r\n", "\n").replace(from, to) }));
        tabContext.run(page.tab, () => {
          page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), row] }));
          page.drafts.resetDraftForNode(row);
        });
        type("start", "start w1;");
        await new Promise<void>((resolve) => setImmediate(resolve));
        type("start", "w2; start");
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page);
        records.failing = 0;
        page = await editorPage();
        await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        expect([count(body, "w1;"), count(body, "w2;")], body).toEqual([1, 1]);
      });
    });

  // (recovery has the refused words: nothing of them is kept for a next page, which would send the older text again)
  it.each(KINDS)("leaves nothing for the next page once the draft's save of what it took over is refused: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    await asKind(device, async () => {
      const page = await editorPage();
      await show(page, note);
      await rest(page);
      const other = await makeNote("other");
      await show(page, other);
      await rest(page);
      expect((await direct("DELETE", `/api/nodes/${note}`)).status).toBe(200);
      records.failing = 50;
      tabContext.run(page.tab, () => {
        const row = page.tab.mods.appStore.getNode(note)!;
        page.drafts.resetDraftForNode(row);
        page.drafts.typeIntoDraft(note, { markdown: "start w1;" });
      });
      await rest(page);
      await flush(page);
      await rest(page);
      expect(JSON.stringify(await unsentCards(page))).toContain("w1;");
      tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: "start w1; w2;" }));
      expect(await unsent(page)).toEqual([]);
    });
  });

  it.each(KINDS)("does not bring back words deleted again after the draft took over, when the page then leaves: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    await asKind(device, async () => {
      let page = await editorPage();
      const row = await nodeOn(page, note);
      records.failing = 50;
      const type = (markdown: string) => tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown }));
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), row] }));
        page.drafts.resetDraftForNode(row);
      });
      type("start w1;");
      await new Promise<void>((resolve) => setImmediate(resolve));
      type("start");
      page.tab.fire("pagehide");
      await new Promise<void>((resolve) => setImmediate(resolve));
      kill(page);
      records.failing = 0;
      page = await editorPage();
      await flush(page);
      await rest(page);
      expect(await bodyOf(note)).toBe("start");
    });
  });

  it.each(KINDS.flatMap(([kind, device]) => ([["the note's writer", "writer"], ["a part moved into a child note", "child"]] as const).map(([by, how]) => [`${by}, ${kind}`, device, how] as const)))(
    "keeps a rewrite when the note is left, opened again and typed in as the page goes: %s", async (_name, device, how) => {
      start();
      await asKind(device, async () => {
        const note = await makeNote("start\n\np1;");
        const other = await makeNote("other");
        let page = await editorPage();
        await show(page, note);
        const row = await nodeOn(page, note);
        const rewrite = (await drive(inPage(page, () => page.drafts.beginBodyRewrite(row))))!;
        const from = rewrite.body.indexOf("p1;");
        let to = rewrite.body.replace("p1;", "z1;");
        if (how === "writer") await drive(inPage(page, () => page.writers.noteWriter.patch(note, { markdown: to }, { baseMarkdown: rewrite.body })));
        else {
          const moved = await drive(inPage(page, () => page.writers.blockChildWriter.moveSelectionToChild(note, { from, to: from + 3, text: "p1;" })));
          if (moved?.kind !== "done") throw new Error(`not moved: ${moved?.kind}`);
          to = moved.noteMarkdown;
        }
        await run(page, async () => { rewrite.adopt(to); });
        // (away and straight back, on the rows this page holds)
        for (const id of [other, note]) {
          const opened = { ...await nodeOn(page, id), ...(id === note ? { markdown: rowOn(page, note) } : {}) };
          tabContext.run(page.tab, () => page.drafts.resetDraftForNode(opened));
        }
        press(page, note, "w1;");
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page, false);
        page = await editorPage();
        await show(page, note);
        await rest(page);
        await flush(page);
        await rest(page);
        expect(await bodyOf(note)).toBe(`${to}\n\nw1;`);
      });
    });

  // (left before they were sent, so the note's row read them with the editor's line breaks: the next editor takes the row as the server's)
  it.each(KINDS.flatMap(([kind, device]) => [["line breaks", "\n"], ["Windows line breaks", "\r\n"]].flatMap(([name, eol]) => ([["online", false, false], ["offline", true, false], ["offline, another device first", true, true]] as const).map(([net, offline, others]) => [`${name as string}, ${net}, ${kind}`, device, eol as string, offline, others] as const))))(
    "keeps what is typed on coming back to a note whose words were sent after it was left, when the page then leaves at once, on %s", async (_kind, device, eol, offline, others) => {
      start();
      const note = await makeNote(["a1;", "start"].join(eol + eol));
      const other = await makeNote("other");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, note);
        await rest(page);
        if (offline) tabContext.run(page.tab, () => page.tab.goOffline());
        press(page, note, "w1;");
        await show(page, other);
        if (offline) {
          await rest(page, "net");
          const base = await bodyOf(note);
          if (others) expect((await direct("PATCH", `/api/nodes/${note}`, { markdown: base.replace("a1;", "a1; far;"), base_markdown: base })).status).toBe(200);
          tabContext.run(page.tab, () => page.tab.goOnline());
        }
        await rest(page);
        await flush(page);
        expect(count(await bodyOf(note), "w1;")).toBe(1);
        if (offline) tabContext.run(page.tab, () => page.tab.goOffline());
        // (the note as this page has it, not as the server does)
        tabContext.run(page.tab, () => page.drafts.resetDraftForNode(page.tab.mods.appStore.getNode(note)!));
        // (a key comes a moment after the editor, its record is not open yet)
        await new Promise<void>((resolve) => setImmediate(resolve));
        press(page, note, "w3;");
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page);
        page = await editorPage();
        await flush(page);
        await rest(page);
        expect(await recovery(page)).toEqual([]);
        const body = await bodyOf(note);
        expect([count(body, "w1;"), count(body, "w3;")], body).toEqual([1, 1]);
        if (others) expect(count(body, "far;")).toBe(1);
        else if (eol === "\r\n") expect(body).toContain("a1;\r\n\r\nstart");
      });
    });

  // (typed in three pages with a rewrite queued between: each page's row showed only some of it, a text the server never had)
  it.each(KINDS.flatMap(([kind, device]) => [["line breaks", "\n"], ["Windows line breaks", "\r\n"]].map(([name, eol]) => [`${name}, ${kind}`, device, eol!] as const)))(
    "shows the server's text on the row once everything typed and rewritten offline is sent, and builds on it: %s", async (_kind, device, eol) => {
      start();
      const note = await makeNote(["start", "p1;", "p2;"].join(eol + eol));
      const other = await makeNote("other");
      await asKind(device, async () => {
        const reload = async () => {
          page.tab.fire("pagehide");
          await new Promise<void>((resolve) => setImmediate(resolve));
          kill(page);
          page = await editorPage({ offline: true });
          await show(page, note);
        };
        let page = await editorPage();
        await show(page, note);
        await rest(page);
        tabContext.run(page.tab, () => page.tab.goOffline());
        press(page, note, "w1;");
        await show(page, other);
        await rest(page, "net");
        await reload();
        const row = await nodeOn(page, note);
        const rewrite = (await drive(inPage(page, () => page.drafts.beginBodyRewrite(row)), "net"))!;
        const to = rewrite.body.replace("p1;", "z1;");
        await drive(inPage(page, () => page.writers.noteWriter.patch(note, { markdown: to }, { baseMarkdown: rewrite.body })), "net");
        await run(page, async () => { rewrite.adopt(to); });
        press(page, note, "w2;");
        await rest(page, "net");
        await reload();
        press(page, note, "w3;");
        await show(page, other);
        await rest(page, "net");
        tabContext.run(page.tab, () => page.tab.goOnline());
        await rest(page);
        await flush(page);
        await flush(page);
        const first = await bodyOf(note);
        expect(["w1;", "w2;", "w3;", "z1;", "p1;"].map((word) => count(first, word)), first).toEqual([1, 1, 1, 1, 0]);
        expect(rowOn(page, note)).toBe(first);
        // (the next sync has not come)
        tabContext.run(page.tab, () => page.tab.goOffline());
        tabContext.run(page.tab, () => page.drafts.resetDraftForNode(page.tab.mods.appStore.getNode(note)!));
        press(page, note, "w4;");
        press(page, note, "w5;");
        await rest(page, "net");
        tabContext.run(page.tab, () => page.tab.goOnline());
        await rest(page);
        await flush(page);
        await flush(page);
        expect(await recovery(page)).toEqual([]);
        const body = await bodyOf(note);
        expect(["w1;", "w2;", "w3;", "w4;", "w5;", "z1;", "p1;"].map((word) => count(body, word)), body).toEqual([1, 1, 1, 1, 1, 1, 0]);
        expect(onScreen(page, note).replaceAll("\r\n", "\n")).toBe(body.replaceAll("\r\n", "\n"));
      });
    });

  it.each(KINDS)("sends the body on a manual save without waiting for a pause: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, note);
      await rest(page);
      tabContext.run(page.tab, () => page.tab.mods.appStore.setAppState({ selectedId: note }));
      press(page, note, "w-manual");
      await drive(inPage(page, () => page.drafts.saveDraft(note)));
      expect(count(await bodyOf(note), "w-manual")).toBe(1);
    });
  });

  it.each(KINDS)("records what is typed after a room lets go of a note opened again while it held it: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, note);
      await rest(page);
      const hold = tabContext.run(page.tab, () => page.rooms.holdNoteForRoom(note))!;
      await show(page, other);
      await show(page, note);
      await run(page, async () => { hold.release({ stored: true }); });
      press(page, note, "w-after");
      expect(status(page)).toBe("unsaved");
      await rest(page);
      await flush(page);
      expect(count(await bodyOf(note), "w-after")).toBe(1);
      expect(status(page)).toBe("saved");
    });
  });

  it.each(KINDS)("records the room's unstored words when the room lets go: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, note);
      await rest(page);
      const hold = tabContext.run(page.tab, () => page.rooms.holdNoteForRoom(note))!;
      press(page, note, "w-room");
      await run(page, async () => { hold.release({ stored: false, base: "start" }); });
      press(page, note, "w-after");
      await rest(page);
      await flush(page);
      const body = await bodyOf(note);
      expect([count(body, "w-room"), count(body, "w-after")], body).toEqual([1, 1]);
    });
  });

  it.each(KINDS)("shows words typed offline on the note's row, also after a reload: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    await asKind(device, async () => {
      let page = await editorPage();
      await show(page, note);
      await show(page, other);
      await show(page, note);
      tabContext.run(page.tab, () => page.tab.goOffline());
      press(page, note, "w-away");
      await show(page, other);
      await rest(page, "net");
      expect(rowOn(page, note)).toContain("w-away");
      // the server's copy put over the row meanwhile does not take the unsent words off it
      await run(page, async () => { page.tab.mods.appStore.setData((state) => ({ ...state, nodes: state.nodes.map((n) => (n.id === note ? { ...n, markdown: "start" } : n)) })); });
      await rest(page, "net");
      expect(rowOn(page, note)).toContain("w-away");
      kill(page);
      page = await editorPage({ offline: true });
      const row = await nodeOn(page, note);
      await run(page, async () => { page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), row] })); });
      await rest(page, "net");
      expect(rowOn(page, note)).toContain("w-away");
      page.tab.goOnline();
      await rest(page);
      await flush(page);
      expect(count(await bodyOf(note), "w-away")).toBe(1);
    });
  });

  it("shows a rewrite of the whole body made offline while typed words wait, and keeps every word once", async () => {
    start();
    const note = await makeNote("start\n\nmiddle");
    const page = await editorPage();
    await show(page, note);
    await rest(page);
    tabContext.run(page.tab, () => page.tab.goOffline());
    press(page, note, "w-before");
    await rest(page, "net");
    const session = tabContext.run(page.tab, () => page.drafts.beginNoteSession(note));
    const from = onScreen(page, note);
    const to = from.replace("middle", "w-rewritten");
    await drive(inPage(page, () => page.tab.mods.writeQueue.submitWrite({ method: "PATCH", path: `/api/nodes/${note}`, body: JSON.stringify({ markdown: to, base_markdown: from }), online: false, idemKey: randomUUID() })), "net");
    await run(page, async () => { session.adopt(to); });
    expect(onScreen(page, note)).toBe(to);
    press(page, note, "w-next");
    await rest(page, "net");
    page.tab.goOnline();
    await rest(page);
    await flush(page);
    await flush(page);
    const body = await bodyOf(note);
    expect([count(body, "w-before"), count(body, "w-rewritten"), count(body, "w-next"), count(body, "middle")], body).toEqual([1, 1, 1, 0]);
    expect(await unsentCards(page)).toEqual([]);
  });

  it("shows the newest words of a note rewritten offline, on its row and on opening it again", async () => {
    start();
    const note = await makeNote("start\n\nmiddle");
    const other = await makeNote("other");
    const page = await editorPage();
    await show(page, note);
    await rest(page);
    tabContext.run(page.tab, () => page.tab.goOffline());
    press(page, note, "w-before");
    await rest(page, "net");
    const session = tabContext.run(page.tab, () => page.drafts.beginNoteSession(note));
    const from = onScreen(page, note);
    const to = from.replace("middle", "w-rewritten");
    await drive(inPage(page, () => page.tab.mods.writeQueue.submitWrite({ method: "PATCH", path: `/api/nodes/${note}`, body: JSON.stringify({ markdown: to, base_markdown: from }), online: false, idemKey: randomUUID() })), "net");
    await run(page, async () => { session.adopt(to); });
    press(page, note, "w-next");
    await rest(page, "net");
    const latest = onScreen(page, note);
    await show(page, other);
    await rest(page, "net");
    expect(rowOn(page, note)).toBe(latest);
    await show(page, note, rowOn(page, note));
    expect(onScreen(page, note)).toBe(latest);
    page.tab.goOnline();
    await rest(page);
    await flush(page);
    await flush(page);
    const body = await bodyOf(note);
    expect([count(body, "w-before"), count(body, "w-rewritten"), count(body, "w-next")], body).toEqual([1, 1, 1]);
  });

  // ── the record cannot be opened ──────────────────────────────────────────

  const FAILURES = [["once", 1], ["twice", 2], ["every time", 1000]] as const;
  const BOTH = KINDS.flatMap(([kind, device]) => FAILURES.map(([often, times]) => [`${often}, ${kind}`, device, times] as const));

  it.each(BOTH)("sends what is typed when the record fails to open %s", async (_kind, device, times) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      records.failing = times;
      await show(page, note);
      press(page, note, "w-x");
      await rest(page);
      await show(page, other);
      await show(page, note, rowOn(page, note));
      expect(onScreen(page, note)).toContain("w-x");
      press(page, note, "w-y");
      await rest(page);
      await flush(page);
      const body = await bodyOf(note);
      expect([count(body, "w-x"), count(body, "w-y")], body).toEqual([1, 1]);
      expect(status(page)).toBe("saved");
      expect(await unsentCards(page)).toEqual([]);
    });
  });

  it.each(BOTH)("keeps the words when the editor leaves while the record fails to open %s", async (_kind, device, times) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      await show(page, other);
      await rest(page);
      // (a page whose writes count on this device has no network between it and them)
      const net: Fate = device ? "deliver" : "net";
      if (!device) tabContext.run(page.tab, () => page.tab.goOffline());
      const rows = [await nodeOn(page, note), await nodeOn(page, other)];
      records.failing = times;
      tabContext.run(page.tab, () => {
        page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), rows[0]] }));
        page.drafts.resetDraftForNode(rows[0]);
        page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-x" });
        page.drafts.resetDraftForNode(rows[1]);
      });
      await rest(page, net);
      expect(rowOn(page, note)).toContain("w-x");
      await show(page, note, rowOn(page, note));
      expect(onScreen(page, note)).toContain("w-x");
      await rest(page, net);
      // (only what the server has is called saved)
      if (status(page) === "saved") expect(count(await bodyOf(note), "w-x")).toBe(1);
      if (!device) page.tab.goOnline();
      await rest(page);
      await flush(page);
      expect(count(await bodyOf(note), "w-x")).toBe(1);
      expect(await unsentCards(page)).toEqual([]);
    });
  });

  it.each(KINDS)("keeps the newer words when an editor closed before them fails to open its record later: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await asKind(device, async () => {
      // (a page whose writes count on this device has no network between it and them)
      const net: Fate = device ? "deliver" : "net";
      await show(page, note);
      await rest(page);
      if (!device) tabContext.run(page.tab, () => page.tab.goOffline());
      const rows = [await nodeOn(page, note), await nodeOn(page, other)];
      const open = (row: typeof rows[0]) => tabContext.run(page.tab, () => page.drafts.resetDraftForNode(row));
      tabContext.run(page.tab, () => page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), rows[0]] })));
      // (nothing is driven from here on: the note's first record is still closing, and the next editor waits for that)
      open(rows[1]);
      open(rows[0]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      records.failing = 1000;
      press(page, note, "w-x");
      open(rows[1]);
      open(rows[0]);
      press(page, note, "w-y");
      // the page is hidden and shown again: what the second editor has goes to the draft's own saves
      await new Promise<void>((resolve) => setImmediate(resolve));
      page.tab.fire("pagehide");
      page.tab.fire("visibilitychange");
      press(page, note, "w-z");
      await rest(page, net);
      const shown = onScreen(page, note);
      expect(["w-x", "w-y", "w-z"].map((word) => count(shown, word)), shown).toEqual([1, 1, 1]);
      records.failing = 0;
      if (!device) page.tab.goOnline();
      await rest(page);
      await flush(page);
      const body = await bodyOf(note);
      expect(["w-x", "w-y", "w-z"].map((word) => count(body, word)), body).toEqual([1, 1, 1]);
      expect(await unsentCards(page)).toEqual([]);
    });
  });

  it.each(BOTH)("keeps the words when the page closes and the record fails to open %s", async (_kind, device, times) => {
    start();
    const note = await makeNote("start");
    await asKind(device, async () => {
      let page = await editorPage();
      await show(page, note);
      await rest(page);
      kill(page);
      page = await editorPage();
      records.failing = times;
      await show(page, note);
      tabContext.run(page.tab, () => page.tab.goOffline());
      press(page, note, "w-x");
      await rest(page, "net");
      expect(status(page)).toBe("queued");
      page.tab.fire("pagehide");
      await new Promise<void>((resolve) => setImmediate(resolve));
      kill(page);
      page = await editorPage();
      await flush(page);
      await rest(page);
      expect(count(await bodyOf(note), "w-x")).toBe(1);
    });
  });

  it.each(KINDS)("keeps what was typed when the page leaves while an opening that cannot end still hangs: %s", async (_kind, device) => {
    start();
    const note = await makeNote("start");
    await asKind(device, async () => {
      let page = await editorPage();
      records.hanging = true;
      await show(page, note);
      press(page, note, "w-x");
      page.tab.fire("pagehide");
      // (the leaving page's save gets on its way)
      await rest(page);
      records.hanging = false;
      kill(page);
      page = await editorPage();
      await flush(page);
      await rest(page);
      expect(count(await bodyOf(note), "w-x")).toBe(1);
    });
  });

  it.each(KINDS.flatMap(([kind, device]) => [["at once", false], ["while the opening hangs", true]].map(([when, hangs]) => [`${when as string}, ${kind}`, device, hangs as boolean] as const)))(
    "keeps the words of a note already left when the page closes before anything could be recorded: %s", async (_kind, device, hangs) => {
      start();
      const note = await makeNote("start");
      const other = await makeNote("other");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, other);
        const rows = [await nodeOn(page, note), await nodeOn(page, other)];
        records.hanging = hangs;
        tabContext.run(page.tab, () => {
          page.tab.mods.appStore.setData((state) => ({ ...state, nodes: [...state.nodes.filter((n) => n.id !== note), rows[0]] }));
          page.drafts.resetDraftForNode(rows[0]);
          page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-x" });
          page.drafts.resetDraftForNode(rows[1]);
        });
        page.tab.fire("pagehide");
        // (the leaving page's save gets on its way)
        await rest(page);
        records.hanging = false;
        kill(page);
        page = await editorPage();
        await flush(page);
        await rest(page);
        expect(count(await bodyOf(note), "w-x")).toBe(1);
        expect(await unsentCards(page)).toEqual([]);
      });
    });

  it("sends this and other notes on while an earlier page's record cannot be opened, and its words arrive once it can", async () => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    let page = await editorPage();
    await show(page, note);
    tabContext.run(page.tab, () => page.tab.goOffline());
    press(page, note, "w-old");
    await rest(page, "net");
    kill(page);
    page = await editorPage({ offline: true });
    records.failing = 1000;
    await show(page, note, "start");
    press(page, note, "w-x");
    await rest(page, "net");
    press(page, note, "w-y");
    await rest(page, "net");
    page.tab.goOnline();
    await rest(page);
    await flush(page);
    await show(page, other);
    press(page, other, "w-other");
    await rest(page);
    await flush(page);
    expect([count(await bodyOf(note), "w-x"), count(await bodyOf(note), "w-y")]).toEqual([1, 1]);
    expect(count(await bodyOf(other), "w-other")).toBe(1);
    records.failing = 0;
    kill(page);
    page = await editorPage();
    await flush(page);
    await rest(page);
    const body = await bodyOf(note);
    expect([count(body, "w-old"), count(body, "w-x"), count(body, "w-y")], body).toEqual([1, 1, 1]);
    expect(await recovery(page)).toEqual([]);
    expect(await queued(page)).toEqual([]);
  });

  it("does not put a closed editor's older words over a room's text when the page is hidden, and sends them on their own", async () => {
    start();
    const note = await makeNote("start");
    const other = await makeNote("other");
    const page = await editorPage();
    await show(page, other);
    records.hanging = true;
    await show(page, note);
    press(page, note, "w-x");
    await show(page, other);
    await show(page, note, "start");
    tabContext.run(page.tab, () => page.rooms.holdNoteForRoom(note));
    tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: "start\n\nw-theirs\n\nw-room" }));
    page.tab.fire("pagehide");
    await rest(page);
    expect(onScreen(page, note)).toContain("w-room");
    expect(onScreen(page, note)).toContain("w-theirs");
    expect(count(await bodyOf(note), "w-x")).toBe(1);
    records.hanging = false;
  });

  it.each(KINDS.flatMap(([kind, device]) => [true, false].map((stored) => [`${stored ? "stored" : "not stored"}, ${kind}`, device, stored] as const)))(
    "keeps what is typed right after a room ends when the page is reloaded at once: %s", async (_kind, device, stored) => {
      start();
      const note = await makeNote("start");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, note);
        await rest(page);
        const hold = tabContext.run(page.tab, () => page.rooms.holdNoteForRoom(note))!;
        press(page, note, "w-room");
        if (stored) await direct("PATCH", `/api/nodes/${note}`, { markdown: onScreen(page, note), base_markdown: "start" });
        await run(page, async () => { hold.release(stored ? { stored } : { stored, base: "start" }); });
        press(page, note, "w-x");
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page, false);
        page = await editorPage();
        await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        expect([count(body, "w-room"), count(body, "w-x")], body).toEqual([1, 1]);
        expect(await recovery(page)).toEqual([]);
      });
    });

  it.each(KINDS.flatMap(([kind, device]) => [1, 2].map((times) => [`${times} ${times === 1 ? "time" : "times"}, ${kind}`, device, times] as const)))(
    "keeps every word when the note is left and opened again at once and the page goes before the new record is open: %s", async (_kind, device, times) => {
      start();
      const note = await makeNote("start");
      const other = await makeNote("other");
      await asKind(device, async () => {
        let page = await editorPage();
        await show(page, note);
        await rest(page);
        press(page, note, "w0");
        for (let i = 1; i <= times; i++) {
          // (the row reads the unsent words: what is typed next is typed on a text the server never had)
          for (const to of [other, note]) {
            const row = { ...await nodeOn(page, to), ...(to === note ? { markdown: rowOn(page, note) } : {}) };
            tabContext.run(page.tab, () => page.drafts.resetDraftForNode(row));
          }
          expect(onScreen(page, note)).toContain(`w${i - 1}`);
          press(page, note, `w${i}`);
          // (what a key started gets going; the device's storage answers only when driven, so no record is open yet)
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        page.tab.fire("pagehide");
        await new Promise<void>((resolve) => setImmediate(resolve));
        kill(page, false);
        page = await editorPage();
        await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        expect(await recovery(page)).toEqual([]);
        expect(Array.from({ length: times + 1 }, (_, i) => count(body, `w${i}`)), body).toEqual(Array(times + 1).fill(1));
      });
    });

  it.each(KINDS)("in any order of leaving, a room coming and going, offline, reloads, another device, composition and a rewrite, every word is there once: %s", async (_kind, device) => {
    const tally = { typed: 0, rooms: 0, switches: 0, reloads: 0, offline: 0, composed: 0, rewrites: 0, others: 0, failures: 0, left: 0 };
    const paragraphs = ["p1;", "p2;", "p3;", "p4;"];
    for (let round = 0; round < Math.ceil(RUNS / 2); round++) {
      const seed = PROPS_SEED + round;
      let state = (Math.imul(seed, 0x9e3779b1) >>> 0) || 1;
      const below = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
      const trace: string[] = [];
      start();
      await forgetKeys();
      await asKind(device, async () => {
        // (some notes have Windows line breaks: the editor counts each as one)
        const eol = below(3) === 0 ? "\r\n" : "\n";
        const note = await makeNote(["start", ...paragraphs].join(eol + eol));
        const other = await makeNote("other");
        let page = await editorPage();
        await show(page, note);
        let shown = true;
        let offline = false;
        let composing = false;
        let words = 0;
        let rewritten = 0;
        /** The room holding the note, with the text it last stored. */
        let room: { hold: NonNullable<ReturnType<EditorPage["rooms"]["holdNoteForRoom"]>>; stored: string } | null = null;
        const typed: string[] = [];
        const owner = Symbol("ime");
        const net = (): Fate => (offline ? "net" : "deliver");
        const compose = (on: boolean) => { composing = on; tabContext.run(page.tab, () => page.drafts.setEditorComposing(note, on, owner)); };
        const endRoom = async (stores: boolean) => {
          const { hold, stored } = room!;
          room = null;
          const text = shown ? onScreen(page, note) : null;
          if (stores && text !== null && !offline) {
            await direct("PATCH", `/api/nodes/${note}`, { markdown: text, base_markdown: stored });
            await run(page, async () => { hold.release({ stored: true }); });
          } else {
            await drive(inPage(page, async () => { hold.release({ stored: false, base: stored }); }), net());
          }
        };
        for (let step = 0; step < 30; step++) {
          // (keys are apart in time: what a key started by itself gets going; the device's storage answers only when driven)
          await new Promise<void>((resolve) => setImmediate(resolve));
          const act = below(16);
          if (act < 4 && shown) {
            const word = `w${round}x${++words};`;
            trace.push(`type ${word}`);
            press(page, note, word);
            typed.push(word);
            tally.typed++;
          } else if (act === 4) {
            trace.push("wait");
            await rest(page, net());
          } else if (act === 5) {
            trace.push(shown ? "leave" : "back");
            if (composing) compose(false);
            const to = shown ? other : note;
            // (the note as this page has it, its time too: an older row is not called as new as the server's)
            const row = (!shown && tabContext.run(page.tab, () => page.tab.mods.appStore.getNode(note))) || await nodeOn(page, to);
            tabContext.run(page.tab, () => {
              page.tab.mods.appStore.setData((data) => ({ ...data, nodes: [...data.nodes.filter((n) => n.id !== to), row] }));
              page.drafts.resetDraftForNode(row);
            });
            shown = !shown;
            tally.switches++;
            if (below(2)) await rest(page, net());
          } else if (act === 6 && !room && shown && !offline && !composing) {
            trace.push("room starts");
            if (!await drive(inPage(page, () => page.drafts.flushPendingSave()))) continue;
            const stored = await bodyOf(note);
            const hold = tabContext.run(page.tab, () => page.rooms.holdNoteForRoom(note));
            if (!hold) continue;
            room = { hold, stored };
            tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: stored }));
            tally.rooms++;
          } else if (act === 7 && room) {
            const stores = below(2) === 0;
            trace.push(`room ends, ${stores ? "stored" : "not stored"}`);
            await endRoom(stores);
          } else if (act === 8) {
            offline = !offline;
            trace.push(offline ? "offline" : "online");
            tabContext.run(page.tab, () => (offline ? page.tab.goOffline() : page.tab.goOnline()));
            if (offline) tally.offline++; else await rest(page);
          } else if (act === 9 && !room) {
            trace.push("reload");
            composing = false;
            // (a key can come at the same moment the page goes)
            if (shown && below(2)) {
              // (also right after leaving and coming straight back, with no record open yet)
              if (!composing && !room && below(2)) {
                for (const to of [other, note]) {
                  const row = (to === note && tabContext.run(page.tab, () => page.tab.mods.appStore.getNode(note))) || await nodeOn(page, to);
                  tabContext.run(page.tab, () => page.drafts.resetDraftForNode(row));
                }
              }
              const word = `w${round}x${++words};`;
              trace.push(`type ${word} as it goes`);
              press(page, note, word);
              typed.push(word);
              tally.typed++;
            }
            // (a reload, not a crash: the page is told it is going)
            page.tab.fire("pagehide");
            // (a browser runs what the listeners started before it goes on)
            await new Promise<void>((resolve) => setImmediate(resolve));
            kill(page, below(2) === 0);
            page = await editorPage({ offline });
            await show(page, note);
            shown = true;
            tally.reloads++;
          } else if (act === 10 && !offline && !room) {
            const base = await bodyOf(note);
            trace.push(`other device ${step}`);
            await direct("PATCH", `/api/nodes/${note}`, { markdown: `${base}\n\nother${step};`, base_markdown: base });
            tally.others++;
          } else if (act === 11 && shown) {
            trace.push(composing ? "composition ends" : "composition starts");
            compose(!composing);
            if (composing) tally.composed++;
          } else if (act === 12 && shown && !room && !composing && rewritten < paragraphs.length) {
            const row = await nodeOn(page, note);
            const rewrite = await drive(inPage(page, () => page.drafts.beginBodyRewrite(row)), net());
            if (!rewrite || !rewrite.body.includes(paragraphs[rewritten]!)) continue;
            trace.push(`rewrite ${paragraphs[rewritten]}`);
            const to = rewrite.body.replace(paragraphs[rewritten]!, `z${++rewritten};`);
            // (by a writer of the app: the new body goes on the note's row too, which is what leaving and coming back opens)
            await drive(inPage(page, () => page.writers.noteWriter.patch(note, { markdown: to }, { baseMarkdown: rewrite.body })), net());
            await run(page, async () => { rewrite.adopt(to); });
            tally.rewrites++;
          } else if (act === 15 && shown) {
            trace.push("hidden");
            page.tab.fire("pagehide");
            await new Promise<void>((resolve) => setImmediate(resolve));
            // (and shown again)
            page.tab.fire("visibilitychange");
          } else if ((act === 13 || (act === 7 && !room)) && shown && !offline && !composing && !records.failing) {
            // the same note in a second page: it types and goes before its pause, while this one sits idle
            await rest(page);
            const word = `w${round}x${++words};`;
            trace.push(`second page types ${word} and goes`);
            const gone = await editorPage();
            await show(gone, note);
            press(gone, note, word);
            // (long enough for the record to be on the device, too short for the pause that sends it)
            await drive(inPage(gone, () => new Promise<void>((resolve) => setTimeout(resolve, 700))), null);
            kill(gone);
            typed.push(word);
            tally.typed++;
            tally.left++;
            // (what a sync does here: drains the queue; the words are on the server soon after, not only some day)
            await flush(page);
            await rest(page);
            expect(count(await bodyOf(note), word), `${word} not sent\n${trace.join("\n")}`).toBe(1);
            const row = await nodeOn(page, note);
            await run(page, async () => {
              page.tab.mods.appStore.setData((data) => ({ ...data, nodes: data.nodes.map((n) => (n.id === note ? row : n)) }));
              page.drafts.applyRemoteNode(row);
            });
          } else if (act === 14) {
            const times = [1, 2, 1000][below(3)]!;
            records.failing = records.failing > 0 ? 0 : times;
            trace.push(records.failing ? `records fail ${times > 2 ? "from now" : times}` : "records open again");
            if (records.failing) tally.failures++;
          }
        }
        records.failing = 0;
        if (composing) compose(false);
        if (room) await endRoom(true);
        if (offline) tabContext.run(page.tab, () => page.tab.goOnline());
        await rest(page);
        for (let i = 0; i < 6; i++) await flush(page);
        await rest(page);
        const body = await bodyOf(note);
        const cards = await recovery(page);
        const why = `seed ${seed}\n${trace.join("\n")}\n${body}\n${w.backend.log.slice(-30).join("\n")}`;
        for (const word of typed) expect(count(body, word), `${word}\n${why}`).toBe(1);
        for (let i = 0; i < paragraphs.length; i++) expect([count(body, paragraphs[i]!), count(body, `z${i + 1};`)], why).toEqual(i < rewritten ? [0, 1] : [1, 0]);
        expect(cards, why).toEqual([]);
        expect(await queued(page), why).toEqual([]);
        expect(await unsent(page), why).toEqual([]);
        // (what a sync would do: the server's row into the store, and offered to the open editor)
        if (shown) {
          const row = await nodeOn(page, note);
          await run(page, async () => {
            page.tab.mods.appStore.setData((data) => ({ ...data, nodes: data.nodes.map((n) => (n.id === note ? row : n)) }));
            page.drafts.applyRemoteNode(row);
          });
          expect(onScreen(page, note).replaceAll("\r\n", "\n"), why).toBe(body.replaceAll("\r\n", "\n"));
        }
      });
      w.uninstall();
    }
    process.stdout.write(`[typing-editor] ${JSON.stringify(tally)}\n`);
    expect(tally.typed).toBeGreaterThan(0);
  }, 600_000);

  // (the order test above gives every word a line of its own; here the two pages type into one line, so the server has to choose)
  it("two pages typing into one paragraph: every word is in the note, on the left-out side of a conflict it lists, or with the person", async () => {
    const tally = { typed: 0, leftOut: 0, reloads: 0 };
    for (let round = 0; round < RUNS; round++) {
      const seed = PROPS_SEED + round;
      let state = (Math.imul(seed, 0x9e3779b1) >>> 0) || 1;
      const below = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
      const trace: string[] = [];
      start();
      await forgetKeys();
      const note = await makeNote("one two three four five six");
      const open = async () => { const page = await editorPage(); await show(page, note); return page; };
      const pages = [await open(), await open()];
      const typed: string[] = [];
      for (let step = 0; step < 20; step++) {
        const i = below(2);
        const page = pages[i]!;
        const act = below(10);
        if (act < 5) {
          const word = `w${round}x${typed.length};`;
          const parts = onScreen(page, note).split(" ");
          parts.splice(below(parts.length + 1), 0, word);
          trace.push(`page ${i} types ${word}`);
          typed.push(word);
          tabContext.run(page.tab, () => page.drafts.typeIntoDraft(note, { markdown: parts.join(" ") }));
        } else if (act < 7) {
          trace.push("wait until quiet");
          await rest(pages[0]!);
        } else if (act === 7) {
          trace.push(`page ${i} is shown the server's note`);
          const row = await nodeOn(page, note);
          await run(page, async () => {
            page.tab.mods.appStore.setData((data) => ({ ...data, nodes: data.nodes.map((n) => (n.id === note ? row : n)) }));
            page.drafts.applyRemoteNode(row);
          });
        } else if (act === 8) {
          trace.push(`page ${i} goes, another opens`);
          // (long enough for the words to be on the device: the timer, then the write it starts)
          await drive(inPage(page, () => new Promise<void>((resolve) => setTimeout(resolve, 700))), null);
          await drive(inPage(page, () => new Promise<void>((resolve) => setTimeout(resolve, 100))), null);
          await w.pump(200, 0);
          kill(page);
          pages[i] = await open();
          tally.reloads++;
        } else {
          trace.push("a short wait");
          await drive(inPage(page, () => new Promise<void>((resolve) => setTimeout(resolve, 1000 + below(5000)))));
        }
      }
      for (const page of pages) { await rest(page); for (let i = 0; i < 4; i++) await flush(page); }
      const body = await bodyOf(note);
      // what the note's "waits for your decision" lists as left out (components/BodyConflictList.tsx)
      const leftOut = (await q<{ payload: { conflicts: { current: string }[] } }>(
        `SELECT payload FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'BODY_CONFLICT'`, [WS, note],
      )).rows.flatMap((row) => row.payload.conflicts.map((c) => c.current));
      const cards = await recovery(pages[0]!);
      for (const word of typed) {
        tally.typed++;
        if (body.includes(word)) continue;
        const listed = leftOut.some((text) => text.includes(word));
        if (listed) tally.leftOut++;
        expect(listed || cards.some((card) => card.body?.includes(word)), `${word} is only in history\nseed ${seed}\n${trace.join("\n")}\n${body}`).toBe(true);
      }
      w.uninstall();
    }
    process.stdout.write(`[typing-one-paragraph] ${JSON.stringify(tally)}\n`);
    expect(tally.leftOut).toBeGreaterThan(0);
  }, 600_000);
});
