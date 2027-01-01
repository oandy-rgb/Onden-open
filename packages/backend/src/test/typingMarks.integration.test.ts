// Typing marks (spine/typingMarks.ts): what a note remembers of whose typing it took, so that a record of typing delivered later, twice or after a
// restart, is not put in twice. Held here: a room's stores mark their versions (engine B), a save from outside that holds a room's waiting typing marks it,
// a joiner is told what is stored, old writers are forgotten without ever being answered "nothing taken", and the marks travel with the versions to
// another node, also to one that keeps no earlier versions.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { ChangeSet } from "@codemirror/state";
import { REPLICA_LIMITS, type ReplicaSnapshot } from "@onden/markdown/replay";
import { pool, q } from "../db.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { updateNode } from "../services/nodeUpdate.js";
import { applyChangeBundle } from "../spine/stampedImport.js";
import { addDays } from "@onden/markdown";
import { readTypingMarks, storedWriter, typingMarksTogether, type TypingMarks, type TypingWrite } from "../spine/typingMarks.js";
import { versionsWithTheirTexts, type HistoryItem } from "../spine/historyLayer.js";
import { writeInboxHistory } from "../spine/stampedInbox.js";
import type { ActorCtx } from "../types.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { collabWork } from "../modules/collab/room.js";
import { collabModule } from "../modules/collab/index.js";
import { registerModuleEffects } from "../modules/index.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { admit, bundleFor, markWorld, peerOf, resendAll, type Peer } from "./helpers/stampedBundleWorld.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await pool.end(); });

const day = (d: Date) => d.toISOString().slice(0, 10);
const insert = (len: number, at: number, text: string) => ChangeSet.of({ from: at, insert: text }, len).toJSON();

describe.skipIf(!isTestDb)("typing marks of a note and its rooms", () => {
  const { join, submit, roomOf, closeAll, listen, stopListening } = collabRooms;
  let ws = "";
  let ann: ActorCtx, bo: ActorCtx;
  const savedEngine = process.env.ONDEN_COLLAB_ENGINE;
  const newNote = async (markdown: string) => (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Marked',$2,$3) RETURNING id::text`,
    [ws, randomUUID(), markdown])).rows[0]!.id;
  const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const versionTexts = async (id: string) => (await q<{ content: string }>(
    `SELECT b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows.map((r) => r.content);
  const enter = (who: ActorCtx, id: string) => join(who, ws, id, () => {}, { follows: ["eg-walker"], admit: null });
  /** An engine-B editor: its `n`-th edit inserts `text` at `at`, on top of everything the room holds. */
  const edit = async (who: ActorCtx, id: string, client: string, n: number, ops: [at: number, removed: number, text: string][]) => {
    collabWork.clear();
    const room = roomOf(ws, id)!;
    const history = room.engine.history()!;
    const named = new Set(history.edits.flatMap((e) => e.parents));
    const heads = history.edits.length === 0 ? history.heads : history.edits.map((e) => e.id).filter((e) => !named.has(e));
    await submit(who, ws, id, client, room.engine.version, [{ changes: { id: `${client}:${n}`, parents: heads, ops } }], undefined);
  };
  const type = (who: ActorCtx, id: string, client: string, n: number, at: number, text: string) => edit(who, id, client, n, [[at, 0, text]]);

  beforeAll(async () => {
    process.env.ONDEN_COLLAB_ENGINE = "eg-walker";
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Typing marks', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    ann = await persistActor(ws, { id: "", name: "ann", role: "editor", type: "human" });
    bo = await persistActor(ws, { id: "", name: "bo", role: "editor", type: "human" });
    registerModuleEffects(collabModule);
    listen();
  });
  afterEach(() => { closeAll(); });
  afterAll(async () => {
    stopListening();
    closeAll();
    await awaitAllDispatchers();
    if (savedEngine === undefined) delete process.env.ONDEN_COLLAB_ENGINE; else process.env.ONDEN_COLLAB_ENGINE = savedEngine;
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
    await deleteWorkspaceActors(ws);
  });

  it("after a room stored twice, the note says how many of each writer's edits it took", async () => {
    const id = await newNote("note");
    const a = await enter(ann, id), b = await enter(bo, id);
    const born = day(new Date());
    await type(ann, id, a.client_id, 1, 4, " one");
    await type(ann, id, a.client_id, 2, 8, " two");
    await roomOf(ws, id)!.flush();
    expect((await readTypingMarks(ws, id)).taken(a.client_id, born)).toBe(2);
    expect((await readTypingMarks(ws, id)).taken(b.client_id, born)).toBe(0);
    await type(bo, id, b.client_id, 1, 0, "bo: ");
    await type(ann, id, a.client_id, 3, 0, "> ");
    await roomOf(ws, id)!.flush();
    const marks = await readTypingMarks(ws, id);
    expect([marks.taken(a.client_id, born), marks.taken(b.client_id, born)]).toEqual([3, 1]);
  });

  it("a store that merges into a text the room had not heard of marks what the room typed", async () => {
    const id = await newNote("first\n\nsecond");
    const a = await enter(ann, id);
    const born = day(new Date());
    await type(ann, id, a.client_id, 1, 5, " mine");
    stopListening();
    try {
      await updateNode(ws, id, { markdown: "first\n\nsecond theirs" }, { actor: bo, baseMarkdown: "first\n\nsecond" });
      await roomOf(ws, id)!.flush();
    } finally { listen(); }
    expect(await bodyOf(id)).toBe("first mine\n\nsecond theirs");
    expect((await readTypingMarks(ws, id)).taken(a.client_id, born)).toBe(1);
  });

  it("a joiner is told what of each writer's edits the note holds: the room stores what waits first, and what is typed afterwards counts beyond it", async () => {
    const id = await newNote("note");
    const a = await enter(ann, id);
    await type(ann, id, a.client_id, 1, 4, " one");
    const b = await enter(bo, id);
    expect(b.typing?.taken).toEqual({ [a.client_id]: 1, [b.client_id]: 0 });
    expect(b.typing?.born[a.client_id]).toBe(day(new Date()));
    expect(await versionTexts(id)).toContain(b.doc);
    await type(ann, id, a.client_id, 2, 8, " two");
    const edits = (roomOf(ws, id)!.engine.history() as ReplicaSnapshot).edits.map((e) => e.id);
    expect(edits.filter((e) => Number(e.split(":")[1]) > b.typing!.taken[a.client_id]!)).toEqual([`${a.client_id}:2`]);
  });

  it("a joiner knows the day of every editor the room has named, one that has typed nothing too: its later typing can be recorded", async () => {
    const id = await newNote("note");
    const a = await enter(ann, id);
    const b = await enter(bo, id);
    expect(b.typing?.born[a.client_id]).toBe(day(new Date()));
  });

  it("a join does not end the room over typing that can no longer be stored: the joiner gets in, without `typing`", async () => {
    const id = await newNote("note");
    const eve = await persistActor(ws, { id: "", name: `eve-${randomUUID()}`, role: "editor", type: "human" });
    const e = await enter(eve, id);
    await type(eve, id, e.client_id, 1, 4, " theirs");
    await q(`UPDATE space_members SET permission = 'view' WHERE actor_id = $1`, [eve.id]);
    const b = await enter(bo, id);
    expect([b.doc, b.typing]).toEqual(["note theirs", undefined]);
    expect(roomOf(ws, id)!.memberOf(e.client_id)).not.toBeNull();
  });

  describe("a join that waits for the room's store", () => {
    /** Runs `meanwhile` inside the room's next store, after it: whatever a join waits for there has happened by the time the join goes on. */
    const duringStore = (id: string, meanwhile: () => Promise<void>) => {
      const room = roomOf(ws, id)!;
      const store = room.flush.bind(room);
      vi.spyOn(room, "flush").mockImplementationOnce(async () => { await store(); await meanwhile(); });
    };

    it("a person put out of the note while the join waited does not get the text written after", async () => {
      const id = await newNote("note");
      const eve = await persistActor(ws, { id: "", name: `eve-${randomUUID()}`, role: "editor", type: "human" });
      const space = await makeSpace(ws, `shared-${randomUUID()}`, [ann, bo, eve].map((m) => ({ id: m.id, permission: "edit" as const })));
      await putInSpace(id, space);
      expect(await collabRooms.accessTo(eve, ws, id)).toBe("edit");
      const a = await enter(ann, id);
      await type(ann, id, a.client_id, 1, 4, " before");
      duringStore(id, async () => {
        await q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [space, eve.id]);
        await updateNode(ws, id, { markdown: "note before, written after eve was removed" }, { actor: bo, baseMarkdown: "note before" });
      });
      const answer = await enter(eve, id).then((joined) => joined.doc, (error: { status?: number }) => error.status);
      expect(answer).toBe(404);
    });

    it("a person whose editing was taken away while the join waited comes in only to read", async () => {
      const id = await newNote("note");
      const eve = await persistActor(ws, { id: "", name: `eve-${randomUUID()}`, role: "editor", type: "human" });
      const a = await enter(ann, id);
      await type(ann, id, a.client_id, 1, 4, " before");
      duringStore(id, async () => { await q(`UPDATE space_members SET permission = 'view' WHERE actor_id = $1`, [eve.id]); });
      const e = await enter(eve, id);
      expect(e.can_edit).toBe(false);
    });

    it("a room that closed while the join asked whether its writers may still store is not joined: the join gets the note's room anew", async () => {
      const id = await newNote("note");
      const eve = await persistActor(ws, { id: "", name: `eve-${randomUUID()}`, role: "editor", type: "human" });
      const e = await enter(eve, id);
      await type(eve, id, e.client_id, 1, 4, " theirs");
      await q(`UPDATE space_members SET permission = 'view' WHERE actor_id = $1`, [eve.id]);
      const room = roomOf(ws, id)!;
      const authors = room.pendingAuthors.bind(room);
      // the room ends while the join waits on its writers' permission (its own timer, or a store refused)
      vi.spyOn(room, "pendingAuthors").mockImplementationOnce(() => { const of = authors(); void Promise.resolve().then(() => room.close("replaced")); return of; });
      const b = await enter(bo, id);
      expect(room.isClosed).toBe(true);
      expect(roomOf(ws, id)).not.toBe(room);
      expect(roomOf(ws, id)!.memberOf(b.client_id)).not.toBeNull();
    });
  });

  describe("what a room says the note took is never more than the database holds", () => {
    const takenInDb = async (id: string, writer: string) => (await readTypingMarks(ws, id)).taken(writer, day(new Date()));

    it("typing that a save from outside held before the room had all of it: the room does not count it until a version says so", async () => {
      const id = await newNote("note");
      const a = await enter(ann, id);
      await type(ann, id, a.client_id, 1, 4, " mi");
      stopListening();
      let saved;
      try { saved = await updateNode(ws, id, { markdown: "note mine" }, { actor: ann, baseMarkdown: "note" }); } finally { listen(); }
      await type(ann, id, a.client_id, 2, 7, "ne");
      await roomOf(ws, id)!.external("note mine", saved.eventId!);
      const b = await enter(bo, id);
      expect(b.typing).toBeDefined();
      expect(b.typing!.taken[a.client_id]).toBe(await takenInDb(id, a.client_id));
      // the room's next version says so, and then both say it
      await type(ann, id, a.client_id, 3, 9, "!");
      await roomOf(ws, id)!.flush();
      const c = await enter(bo, id);
      expect([c.typing!.taken[a.client_id], await takenInDb(id, a.client_id)]).toEqual([3, 3]);
    });

    it("typing taken back before it was stored (nothing to save): the room does not count it", async () => {
      const id = await newNote("note");
      const a = await enter(ann, id);
      await type(ann, id, a.client_id, 1, 4, " x");
      await edit(ann, id, a.client_id, 2, [[4, 2, ""]]);
      expect(roomOf(ws, id)!.text).toBe("note");
      const b = await enter(bo, id);
      expect(b.typing!.taken[a.client_id]).toBe(await takenInDb(id, a.client_id));
    });
  });

  it("random typing, deleting, saves from outside that arrive early or late, texts from another device, rooms that close and open again: the room never says more than the database, and both say the same once the room stored", async () => {
    const { leave } = collabRooms;
    const workspaceHead = async () => (await q<{ head: string }>(`SELECT COALESCE(MAX(id), 0)::text AS head FROM domain_events WHERE workspace_id = $1`, [ws])).rows[0]!.head;
    const happened = new Map<string, number>();
    for (const seed of [1, 2, 3, 4, 5]) {
      let state = seed * 2654435761 >>> 0;
      const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const pick = <T,>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
      const id = await newNote("start");
      let room = null as ReturnType<typeof roomOf> | null;
      let writers: { who: ActorCtx; client: string; n: number }[] = [];
      const late: { markdown: string; eventId: string }[] = [];
      const steps: string[] = [];
      const fail = (what: string) => `seed ${seed}, after ${steps.join(" ")}: ${what}`;
      const inRoom = async () => {
        if (room && !room.isClosed && roomOf(ws, id) === room) return room;
        writers = [];
        for (const who of [ann, bo]) writers.push({ who, client: (await enter(who, id)).client_id, n: 0 });
        return (room = roomOf(ws, id)!);
      };
      /** What a joiner is told, against what the database holds, for each writer of the room. */
      const compare = async () => {
        const r = await inRoom();
        const reader = await enter(bo, id);
        leave(ws, id, reader.client_id);
        const marks = await readTypingMarks(ws, id);
        if (roomOf(ws, id) !== r || !reader.typing) return null;
        happened.set("compared", (happened.get("compared") ?? 0) + 1);
        return writers.map((w) => [reader.typing!.taken[w.client] ?? 0, marks.taken(w.client, day(new Date()))] as const);
      };
      const typeSome = async (w: { who: ActorCtx; client: string; n: number }) => {
        const r = await inRoom();
        await type(w.who, id, w.client, ++w.n, Math.floor(random() * (r.text.length + 1)), pick(["a", "bc", "def", "\n"]));
      };
      for (let step = 0; step < 40; step++) try {
        const r = await inRoom();
        const w = pick(writers);
        const kind = pick(["type", "type", "delete", "type and take back", "outside", "outside late", "outside ahead", "deliver", "from another device", "flush", "reopen", "compare"] as const);
        steps.push(kind);
        happened.set(kind, (happened.get(kind) ?? 0) + 1);
        if (kind === "type") await typeSome(w);
        else if (kind === "delete" && r.text.length > 0) {
          const at = Math.floor(random() * r.text.length);
          await edit(w.who, id, w.client, ++w.n, [[at, Math.min(1 + Math.floor(random() * 3), r.text.length - at), ""]]);
        } else if (kind === "type and take back") {
          const at = Math.floor(random() * (r.text.length + 1));
          await type(w.who, id, w.client, ++w.n, at, "zz");
          await edit(w.who, id, w.client, ++w.n, [[at, 2, ""]]);
        } else if (kind === "outside ahead") {
          // a page saves what its editor shows before the room has heard all of it; the rest reaches the room afterwards
          const body = await bodyOf(id);
          const at = Math.floor(random() * (r.text.length + 1)), text = pick(["x", "yz"]);
          const ahead = r.text.slice(0, at) + text + r.text.slice(at);
          stopListening();
          try {
            const saved = await updateNode(ws, id, { markdown: ahead }, { actor: ann, baseMarkdown: body });
            if (saved.eventId) late.push({ markdown: String(saved.node.markdown), eventId: saved.eventId });
          } finally { listen(); }
          await type(w.who, id, w.client, ++w.n, at, text);
        } else if (kind === "outside" || kind === "outside late") {
          const body = await bodyOf(id);
          if (r.text === body) continue;
          if (kind === "outside") { await updateNode(ws, id, { markdown: r.text }, { actor: ann, baseMarkdown: body }); await collabRooms.reactionsSettled(); continue; }
          stopListening();
          try {
            const saved = await updateNode(ws, id, { markdown: r.text }, { actor: ann, baseMarkdown: body });
            if (saved.eventId) late.push({ markdown: String(saved.node.markdown), eventId: saved.eventId });
          } finally { listen(); }
        } else if (kind === "deliver" && late.length > 0) {
          const notice = late.shift()!;
          await r.external(notice.markdown, notice.eventId);
        } else if (kind === "from another device") {
          await r.reread(await bodyOf(id), await workspaceHead());
        } else if (kind === "flush") await r.flush();
        else if (kind === "reopen") { await r.flush(); closeAll(); late.length = 0; }
        else if (kind === "compare") {
          for (const [said, held] of (await compare()) ?? []) expect(held === "unknown" ? -1 : said <= held, fail(`the room says ${said}, the database ${held}`)).toBe(true);
        }
        if (step % 8 === 7) {
          // the room stores what each of its writers typed last: then the room and the database say the same
          late.length = 0;
          await inRoom();
          for (const each of [...writers]) await typeSome(each);
          await (await inRoom()).flush();
          const both = await compare();
          if (both) for (const [said, held] of both) expect(said, fail(`stored: the room says ${said}, the database ${held}`)).toBe(held);
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith(`seed ${seed},`)) throw error;
        throw new Error(fail(String(error)), { cause: error });
      }
      closeAll();
    }
    for (const kind of ["type", "delete", "type and take back", "outside", "outside late", "outside ahead", "deliver", "from another device", "flush", "reopen", "compare", "compared"]) expect(happened.get(kind) ?? 0, kind).toBeGreaterThan(0);
  }, 240_000);

  it("a year of one note's versions, five writers a day, regrouped for a device without the earlier versions: written as fast as without the marks", async () => {
    const note = randomUUID();
    const pagesOf = (marked: boolean): HistoryItem[][] => {
      const blobs: HistoryItem[] = [], versions: HistoryItem[] = [];
      for (let i = 0; i < 365 * 50; i++) {
        const on = addDays("2026-01-01", Math.floor(i / 50));
        blobs.push({ kind: "blob", hash: `h${i}`, content: `save ${i} `.padEnd(300, "t") });
        versions.push({ kind: "version", version: { noteId: note, unit: "body", key: `k${i}`, kind: "updated", title: null, contentHash: `h${i}`, at: on, wall: null, counter: null,
          ordinal: 0, recordedBy: note, authorKind: "user", authorId: null, restoredFrom: null, sourceName: null, positions: [], gen: 1,
          ...(marked ? { typingMarks: { to: addDays(on, -30), of: [{ writer: `w-${on}-${i % 5}`.padEnd(40, "x"), n: i + 1, born: on, by: ann.id, at: on }] } } : {}) } });
      }
      return [blobs, versions];
    };
    const write = async (marked: boolean) => {
      const rows = versionsWithTheirTexts(pagesOf(marked));
      const started = performance.now();
      for (const [i, row] of rows.entries()) await writeInboxHistory(ws, i + 1, row);
      const ms = performance.now() - started;
      const bytes = (await q<{ n: string }>(`SELECT sum(pg_column_size(content))::text AS n FROM sync_inbox WHERE workspace_id = $1 AND kind = 'history'`, [ws])).rows[0]!.n;
      await q(`DELETE FROM sync_inbox WHERE workspace_id = $1`, [ws]);
      return { ms, bytes: Number(bytes), sent: JSON.stringify(pagesOf(marked)).length };
    };
    const bare = await write(false), marked = await write(true);
    console.log(`[typing marks] a year of versions: sent ${marked.sent} B (without marks ${bare.sent} B); written ${marked.bytes} B in ${Math.round(marked.ms)} ms (without marks ${bare.bytes} B in ${Math.round(bare.ms)} ms)`);
    expect(marked.sent).toBeLessThan(bare.sent * 2);
    expect(marked.bytes).toBeLessThan(bare.bytes * 1.2);
    expect(marked.ms).toBeLessThan(bare.ms * 3 + 2_000);
  }, 240_000);

  it("a save from outside the room that holds the room's waiting typing marks it, and the room finds its typing stored", async () => {
    const id = await newNote("note");
    const a = await enter(ann, id);
    const born = day(new Date());
    await type(ann, id, a.client_id, 1, 4, " mine");
    await updateNode(ws, id, { markdown: "note mine" }, { actor: ann, baseMarkdown: "note" });
    expect((await readTypingMarks(ws, id)).taken(a.client_id, born)).toBe(1);
    await roomOf(ws, id)!.flush();
    expect(roomOf(ws, id)!.hasPendingEdits()).toBe(false);
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("when the window starts anew over typing not stored yet, a later joiner still starts from a text the note has held", async () => {
    const id = await newNote("first\n\nsecond");
    const a = await enter(ann, id);
    await type(ann, id, a.client_id, 1, 5, " typed");
    const limits = REPLICA_LIMITS as { maxWindow: number };
    const before = limits.maxWindow;
    limits.maxWindow = 1; // the outside save below finds the window full
    try {
      await updateNode(ws, id, { markdown: "first\n\nsecond outside" }, { actor: bo, baseMarkdown: "first\n\nsecond" });
      await vi.waitFor(() => expect(roomOf(ws, id)!.text).toContain("outside"));
    } finally { limits.maxWindow = before; }
    const b = await enter(bo, id);
    expect(b.doc).toBe("first typed\n\nsecond outside");
    expect(await versionTexts(id)).toContain(b.doc);
    expect(b.typing).toBeDefined();
  });

  it("the edits a room makes of texts saved outside it name their room and their text, so two rooms of one note never make the same one", async () => {
    const id = await newNote("note");
    const outside = async (markdown: string, base: string) => {
      await enter(ann, id);
      await updateNode(ws, id, { markdown }, { actor: bo, baseMarkdown: base });
      await vi.waitFor(() => expect(roomOf(ws, id)!.text).toBe(markdown));
      const names = (roomOf(ws, id)!.engine.history() as ReplicaSnapshot).edits.map((e) => e.id);
      closeAll();
      return names;
    };
    const [first] = await outside("note one", "note");
    const [second] = await outside("note two", "note one");
    expect(first).not.toBe(second);
    const hash = (text: string) => createHash("sha256").update(text).digest("base64url");
    expect(first).toMatch(new RegExp(`^stored-[a-z0-9]{8}-${hash("note one")}:1$`));
    expect(second).toContain(hash("note two"));
    expect(storedWriter("abcdefgh", "x").length + ":999999".length).toBeLessThanOrEqual(80);
  });

  describe("forgetting old writers", () => {
    const start = Date.parse("2026-03-01T12:00:00Z"), DAY = 86_400_000;
    const at = (days: number) => vi.setSystemTime(start + days * DAY);
    const born = (days: number) => day(new Date(start + days * DAY));
    let note = "", saves = 0;
    const mark = async (writes: TypingWrite[]) => {
      const before = await bodyOf(note);
      await updateNode(ws, note, { markdown: `${before} ${++saves}` }, { actor: ann, baseMarkdown: before, typing: writes });
    };
    const write = (writer: string, n: number, days: number): TypingWrite => ({ writer, n, born: born(days), by: ann.id });
    const fresh = async () => { vi.useFakeTimers({ toFake: ["Date"] }); note = await newNote("note"); };

    it("a writer not heard of for a month is unknown, never 'nothing taken'; one born since has nothing taken", async () => {
      await fresh();
      at(0); await mark([write("old", 4, 0)]);
      at(20);
      expect((await readTypingMarks(ws, note)).taken("old", born(0))).toBe(4);
      at(40); await mark([write("new", 1, 40)]);
      const marks = await readTypingMarks(ws, note);
      expect(marks.taken("old", born(0))).toBe("unknown");
      expect(marks.taken("never-marked", born(0))).toBe("unknown");
      expect(marks.taken("new", born(40))).toBe(1);
      expect(marks.taken("later", born(41))).toBe(0);
    });

    it("a mark just taken by a node whose clock is over a month slow is not forgotten", async () => {
      await fresh();
      at(0); await mark([write("first", 1, 0)]);
      at(-45); await mark([write("slow", 2, 0)]); // the writer was born by the server's day
      at(1); await mark([write("third", 1, 1)]);
      expect((await readTypingMarks(ws, note)).taken("slow", born(0))).toBe(2);
    });

    it("after old marks were forgotten, two people typing now can both still be answered", async () => {
      await fresh();
      at(0); await mark([write("old", 1, 0)]);
      at(45); await mark([write("ann-now", 3, 45)]);
      const marks = await readTypingMarks(ws, note);
      expect([marks.taken("ann-now", born(45)), marks.taken("bo-now", born(45))]).toEqual([3, 0]);
    });

    it("a version marked again keeps to one mark a writer, its highest", async () => {
      await fresh();
      at(0); await mark([write("w", 2, 0), write("w", 5, 0), write("w", 3, 0)]);
      const [row] = (await q<{ typing_marks: { of: unknown[] } }>(`SELECT typing_marks FROM note_versions WHERE note_id = $1 AND typing_marks IS NOT NULL`, [note])).rows;
      expect(row!.typing_marks.of).toEqual([{ writer: "w", n: 5, born: born(0), by: ann.id, at: born(0) }]);
    });
  });
});

describe.skipIf(!isTestDb)("typing marks travel with the versions", () => {
  async function twoNodes(): Promise<{ a: Peer; b: Peer }> {
    const na = await openNode("a");
    open.push(na);
    const world = await buildSourceWorld(na);
    const a = peerOf("A", na, world);
    await markWorld(a);
    const cap = await capture(na, world);
    const nb = await openNode("b");
    open.push(nb);
    await fillFrom(nb, world, cap);
    const b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
    return { a, b };
  }
  const born = day(new Date());
  const newNoteOn = async (p: Peer) => {
    const id = randomUUID();
    await onNode(p.node, () => p.call("POST", "/api/nodes", { id, title: "marked", markdown: "start", space_id: p.space }));
    return id;
  };
  const save = (p: Peer, id: string, markdown: string, baseMarkdown: string, typing?: TypingWrite[]) =>
    onNode(p.node, () => updateNode(p.ws, id, { markdown }, { actor: p.owner, baseMarkdown, ...(typing ? { typing } : {}) }));
  const takenOn = (p: Peer, id: string, writer: string) => onNode(p.node, async () => (await readTypingMarks(p.ws, id)).taken(writer, born));
  const take = async (from: Peer, to: Peer) => {
    const bundle = await bundleFor(from, to);
    return onNode(to.node, () => applyChangeBundle(to.ws, bundle));
  };

  it("another node that takes the versions answers the same", async () => {
    const { a, b } = await twoNodes();
    const id = await newNoteOn(a);
    await save(a, id, "start one", "start", [{ writer: "w1", n: 3, born, by: a.owner.id }]);
    await take(a, b);
    expect(await takenOn(b, id, "w1")).toBe(3);
  }, 240_000);

  it("a version already held takes the marks it comes with again, put together with its own: taken twice, or in either order, the answer is the same", async () => {
    const { a, b } = await twoNodes();
    const id = await newNoteOn(a);
    await save(a, id, "start one", "start", [{ writer: "w1", n: 2, born, by: a.owner.id }]);
    await take(a, b);
    // B held that version before with other marks than A's (another device brought it, marked by another room)
    const own: TypingMarks = { to: addDays(born, -30), of: [{ writer: "w2", n: 1, born, by: b.owner.id, at: born }] };
    const marksOnB = () => onNode(b.node, async () => (await q<{ typing_marks: TypingMarks | null }>(
      `SELECT typing_marks FROM note_versions WHERE note_id = $1 AND typing_marks IS NOT NULL ORDER BY version_key`, [id])).rows.map((r) => r.typing_marks));
    await onNode(b.node, () => q(`UPDATE note_versions SET typing_marks = $2 WHERE note_id = $1 AND typing_marks IS NOT NULL`, [id, JSON.stringify(own)]));
    await resendAll(a, b);
    expect([await takenOn(b, id, "w1"), await takenOn(b, id, "w2")]).toEqual([2, 1]);
    const once = await marksOnB();
    await resendAll(a, b);
    expect(await marksOnB()).toEqual(once);
    // and A takes B's the same way: both hold the same marks
    await resendAll(b, a);
    expect([await takenOn(a, id, "w1"), await takenOn(a, id, "w2")]).toEqual([2, 1]);
    // the rule itself: any order, and the same marks again, change nothing
    const theirs = once[0]!;
    expect(typingMarksTogether([own, theirs])).toEqual(typingMarksTogether([theirs, own]));
    expect(typingMarksTogether([theirs, own, theirs])).toEqual(typingMarksTogether([own, theirs]));
  }, 240_000);

  it("a node that stopped waiting for the earlier versions still answers for a writer after someone else saved again", async () => {
    const { a, b } = await twoNodes();
    await onNode(b.node, () => q(`UPDATE sync_join SET history_state = 'given_up' WHERE workspace_id = $1`, [b.ws]));
    const id = await newNoteOn(a);
    await save(a, id, "start mine", "start", [{ writer: "w1", n: 2, born, by: a.owner.id }]);
    await save(a, id, "start mine theirs", "start mine");
    await take(a, b);
    // it keeps the head's version only, which says what the one left out said
    const held = await onNode(b.node, async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM note_versions WHERE note_id = $1`, [id])).rows[0]!.n);
    expect(held).toBe(1);
    expect(await takenOn(b, id, "w1")).toBe(2);
  }, 240_000);
});
