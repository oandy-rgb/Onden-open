// Random room life over the real routes and a real database: people join, type, delete, lose their stream and come back, stay away until the room
// gives up on them and hand back what they had, leave, are taken off the note (or lowered to suggesting) and let back in, a save lands from outside the
// room, the server restarts (stopping cleanly, or dying). After every step the stored note is read, and at every quiet point:
//   converge  every editor in the room shows the room's text
//   stored    the note holds exactly that text
//   kept      a word that reached the note stays; a word the room accepted is in the note unless the room was lost before storing it. The one
//             other place it may be: the record of a conflict (BODY_CONFLICT, the inbox), when a save from outside and the room's store changed
//             the same line (realtime-collab.md §4)
//   once      no word twice, none that nobody typed, a stored deletion does not come back (unless that line was in such a conflict)
//   cut off   nothing typed after a person was taken off reaches any stream of theirs, and they are told
//   handback  a room that still knows an editor takes what it had
//   stays     nobody who was not taken off is told they were, or leaves the member list, and a reconnect to an open room is taken back in
// Every word is one character of its own (Private Use Area), so counting them is exact and a position never splits one.
//
// A red run prints the steps it took. They replay without the generator:  COLLAB_ROOM_TRACE='<the printed JSON>' (or the path of a file holding it).
// More runs: PROPS_RUNS (one run per 40 of it, both merge engines in turn). Seed: PROPS_SEED or COLLAB_ROOM_SEED.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import type { CollabFrame, CollabJoin } from "@onden/contract";
import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import type { ActorCtx } from "../types.js";
import collabRouter from "../modules/collab/routes.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { ROOM_LIMITS } from "../modules/collab/limits.js";
import type { Room } from "../modules/collab/room.js";
import { setMember } from "../services/spaces.js";
import { updateNode } from "../services/nodeUpdate.js";
import { CollabEditorSim } from "./helpers/collabEditor.js";
import { random } from "./helpers/replayHistories.js";
import { persistActor } from "./helpers/persistActor.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";
import { PROPS_RUNS, seedFrom } from "./helpers/propsConfig.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

const NAMES = ["ann", "bo", "cy", "di"];
const KINDS = [
  "join", "type", "delete", "send", "lostAnswer", "receive", "drop", "reconnect", "expire", "comeBack", "leave", "emptyRoom",
  "remove", "readmit", "external", "store", "restartClean", "restartCrash", "check",
] as const;
type Kind = (typeof KINDS)[number];
/** One step, with its own dice: nothing else is drawn while it runs, so the list alone replays a run. */
type Step = [kind: Kind, who: number, a: number, b: number];
/** How often each kind turns up besides the one time every run has it. */
const WEIGHT: Record<Kind, number> = {
  join: 3, type: 16, delete: 3, send: 14, lostAnswer: 2, receive: 8, drop: 3, reconnect: 3, expire: 2, comeBack: 4, leave: 2, emptyRoom: 1,
  remove: 3, readmit: 2, external: 4, store: 5, restartClean: 1, restartCrash: 1, check: 4,
};

function generate(seed: number, length: number): Step[] {
  const next = random(seed);
  const bag = KINDS.flatMap((k) => Array<Kind>(WEIGHT[k]).fill(k));
  const kinds: Kind[] = [...KINDS];
  while (kinds.length < length) kinds.push(bag[next(bag.length)]!);
  for (let i = kinds.length - 1; i > 0; i--) { const j = next(i + 1); [kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!]; }
  return kinds.map((k) => [k, next(NAMES.length), next(1000) / 1000, next(1000) / 1000]);
}

const WORD = /[\uE000-\uF8FF]/g;
const wordsIn = (text: string): string[] => text.match(WORD) ?? [];
const show = (text: string) => text.replace(WORD, (c) => `<${c.charCodeAt(0) - 0xe000}>`).replace(/\n/g, "\\n");

type Stream = { raw: string; frames: CollabFrame[]; done: boolean; cancel(): Promise<void> };
type Editor = {
  person: number; sim: CollabEditorSim; clientId: string; room: Room;
  /** live: in the room with a stream; dropped: in the room, no stream; out: the room is gone for it, its words are on the device. */
  status: "live" | "dropped" | "out";
  stream: Stream | null; lastEventId: number; since: number;
  /** Words it deleted that no answered batch has carried yet. */
  deletes: Set<string>;
};
/** What had been deleted when a batch was made: all that its answer can accept (the same batch is resent after a lost answer). */
type Batch = NonNullable<ReturnType<CollabEditorSim["nextBatch"]>>;
type RoomFate = { reason: string | null; /** the server restarted: no memory of it */ forgotten: boolean };

describe.skipIf(!isTestDb)("live-editing rooms under random comings and goings (DB, over the routes)", () => {
  let owner: ActorCtx;
  const people: ActorCtx[] = [];
  const actors = new Map<string, ActorCtx>();
  let spaceId = "";
  let app: Hono<{ Variables: { actor: ActorCtx | null } }>;
  const savedTiming = { ...collabRooms.timing };
  const limits = ROOM_LIMITS as unknown as { joinsPerTenSeconds: number; streamsPerTenSeconds: number; workMsPerSecond: number; perSecond: { updates: number; cursor: number } };
  const savedLimits = structuredClone(ROOM_LIMITS) as unknown as typeof limits;
  const savedEngine = process.env.ONDEN_COLLAB_ENGINE;
  /** How often each thing really happened, over all runs. */
  const happened = new Map<string, number>();
  const count = (what: string) => happened.set(what, (happened.get(what) ?? 0) + 1);

  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Collab random', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "owner", role: "admin", type: "human" });
    actors.set("owner", owner);
    for (const name of NAMES) {
      const actor = await persistActor(WS, { id: "", name, role: "editor", type: "human" });
      people.push(actor);
      actors.set(name, actor);
    }
    spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
    app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, nextHandler) => { c.set("actor", actors.get(c.req.header("x-test-actor") ?? "") ?? null); await nextHandler(); });
    app.route("/api/collab", collabRouter);
    // Stored only when a step asks; nobody is timed out unless a step shortens the wait. The per-person allowances are not under test here.
    Object.assign(collabRooms.timing, { flush: { idleFlushMs: 600_000, maxFlushMs: 600_000 }, reconnectGraceMs: 600_000, closeGraceMs: 600_000 });
    Object.assign(limits, { joinsPerTenSeconds: 1e9, streamsPerTenSeconds: 1e9, workMsPerSecond: 1e9, perSecond: { updates: 1e9, cursor: 1e9 } });
    collabRooms.listen();
  });
  afterAll(async () => {
    collabRooms.closeAll();
    collabRooms.stopListening();
    Object.assign(collabRooms.timing, savedTiming);
    Object.assign(limits, savedLimits);
    if (savedEngine === undefined) delete process.env.ONDEN_COLLAB_ENGINE; else process.env.ONDEN_COLLAB_ENGINE = savedEngine;
    if (WS) { await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [WS]); await deleteWorkspaceActors(WS); }
  });

  const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
  async function waitFor(what: string | (() => string), met: () => boolean): Promise<void> {
    const until = Date.now() + 2_000;
    while (!met()) {
      if (Date.now() > until) throw new Error(`never happened: ${typeof what === "string" ? what : what()}`);
      await new Promise<void>((r) => setTimeout(r, 1));
    }
  }

  /** One run of `steps` on a fresh note. */
  async function play(steps: readonly Step[]): Promise<void> {
    let wordNo = 0;
    const newWord = () => String.fromCharCode(0xe000 + wordNo++);
    const typed = new Set<string>();
    const word = () => { const w = newWord(); typed.add(w); return w; };
    const initial = `${word()}${word()}\n${word()}${word()}`;
    const note = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Random room',$2,$3) RETURNING id::text`,
      [WS, randomUUID(), initial])).rows[0]!.id;

    /** Reached the note: stays (unless someone deleted it). */
    const must = new Set<string>(wordsIn(initial));
    const deleted = new Set<string>();
    const gone = new Set<string>();
    /** Accepted by a room that may not have stored it yet, and whose. */
    const accepted = new Map<string, number>();
    const acceptedDeletes = new Map<string, number>();
    const deletesIn = new WeakMap<Batch, string[]>();
    const banned = new Set<number>();
    /** Streams of people taken off: the words each may have been sent. */
    const cutOff: { who: string; stream: Stream; allowed: Set<string> }[] = [];
    const fates = new Map<Room, RoomFate>();
    const editors: (Editor | undefined)[] = [];
    const storing: Promise<void>[] = [];
    const failures: string[] = [];
    let sawConflict = false;
    /** The conflicts seen after an earlier step, and the words that stand twice since one of them. */
    let conflictsSeen = 0;
    let undecidedTwice = new Set<string>();

    const conflictCount = async () => (await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM domain_events WHERE target_id = $1 AND event_type = 'BODY_CONFLICT'`, [note])).rows[0]!.n;
    /** What conflicts have recorded for this note: `aside` the text left out (kept for the owner), `contested` every word a conflict touched. */
    async function conflicts(): Promise<{ aside: Set<string>; contested: Set<string> }> {
      const rows = (await q<{ payload: { conflicts: { base: string; incoming: string; current: string }[] } }>(
        `SELECT payload FROM domain_events WHERE target_id = $1 AND event_type = 'BODY_CONFLICT'`, [note])).rows;
      const all = rows.flatMap((r) => r.payload.conflicts);
      if (all.length > 0) sawConflict = true;
      return {
        aside: new Set(all.flatMap((c) => wordsIn(c.current))),
        contested: new Set(all.flatMap((c) => wordsIn(c.base + c.incoming + c.current))),
      };
    }
    const twiceIn = (words: string[]) => words.filter((w, i) => words.indexOf(w) !== i);
    /** The note and its conflicts, oldest first, read at one moment. */
    async function noteWithConflicts(): Promise<{ body: string; said: { incoming: string; current: string }[][] }> {
      return (await q<{ body: string; said: { incoming: string; current: string }[][] }>(
        `SELECT markdown AS body, COALESCE((SELECT jsonb_agg(e.payload->'conflicts' ORDER BY e.id) FROM domain_events e
            WHERE e.target_id = $1::text AND e.event_type = 'BODY_CONFLICT'), '[]') AS said FROM content_nodes WHERE id = $1::uuid`, [note])).rows[0]!;
    }
    /** Where a word may be found: the note, or the text a conflict kept aside. */
    const keptNow = async () => { const body = await bodyNow(); return new Set([...wordsIn(body), ...(await conflicts()).aside]); };

    const bodyNow = async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown;

    const call = (who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      app.request(`/api/collab/notes/${note}${path}`, {
        method, headers: { "content-type": "application/json", "x-test-actor": who, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    /** The room was lost, or is about to be: what it had accepted and not stored is no longer promised. */
    async function forgetUnstored() {
      const body = await bodyNow();
      for (const w of acceptedDeletes.keys()) if (!body.includes(w)) gone.add(w);
      accepted.clear();
      acceptedDeletes.clear();
    }

    function watch(room: Room): void {
      if (fates.has(room)) return;
      const fate: RoomFate = { reason: null, forgotten: false };
      fates.set(room, fate);
      const next = room.onClosed;
      room.onClosed = (reason) => {
        fate.reason = reason;
        // the only ordinary way a room fails here: typing of someone who has since lost the right to write could not be stored under their name
        if (reason === "save_refused" && ![...accepted.values(), ...acceptedDeletes.values()].some((p) => banned.has(p))) failures.push("a room refused a save although nobody who typed had lost the note");
        if (reason === "gone" || reason === "removed") failures.push(`a room closed with ${reason}`);
        if (reason === "replaced" && !fate.forgotten) failures.push("a room gave up (replaced)");
        next(reason);
      };
    }

    /** Reads a stream to its end. Only someone taken off may be told so. */
    function readStream(person: number, res: Response, onFrame: (frame: CollabFrame, id: number | null) => void = () => {}): Stream {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const stream: Stream = { raw: "", frames: [], done: false, cancel: async () => { await reader.cancel().catch(() => {}); } };
      let buffer = "";
      void (async () => {
        for (;;) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
          if (done || !value) break;
          const chunk = decoder.decode(value, { stream: true });
          stream.raw += chunk;
          buffer += chunk;
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop()!;
          for (const block of blocks) {
            const lines = block.split("\n");
            const data = lines.find((l) => l.startsWith("data:"));
            if (!data) continue;
            const frame = JSON.parse(data.slice(5)) as CollabFrame;
            const id = lines.find((l) => l.startsWith("id:"));
            stream.frames.push(frame);
            if (frame.kind === "closed" && frame.reason === "removed" && !banned.has(person)) failures.push(`stays: ${NAMES[person]} was put out of the room without having been taken off`);
            onFrame(frame, id ? Number(id.slice(3)) : null);
          }
        }
        stream.done = true;
      })();
      return stream;
    }

    const streamPath = (clientId: string, since: number) => `/stream?client_id=${encodeURIComponent(clientId)}&since=${since}`;

    async function openStream(ed: Editor): Promise<boolean> {
      // an open room that still lists this editor takes the connection back
      const welcome = !banned.has(ed.person) && !ed.room.isClosed && ed.room.memberOf(ed.clientId) !== null;
      const res = await call(NAMES[ed.person]!, "GET", streamPath(ed.clientId, ed.since), undefined,
        ed.lastEventId >= 0 ? { "Last-Event-ID": String(ed.lastEventId) } : {});
      if (res.status !== 200) {
        expect(welcome, `stays: ${NAMES[ed.person]} could not reconnect to their room: ${res.status}`).toBe(false);
        expect([403, 404, 409], `opening a stream answered ${res.status}`).toContain(res.status);
        ed.status = "out";
        return false;
      }
      const stream = readStream(ed.person, res, (frame, id) => {
        if (ed.stream !== stream) return; // an old connection: the browser no longer listens to it
        if (id !== null) ed.lastEventId = id;
        ed.sim.inbox.push(frame);
        if (frame.kind === "closed") ed.status = "out";
      });
      ed.stream = stream;
      ed.status = "live";
      if (welcome) {
        await waitFor(`${NAMES[ed.person]}'s reconnect is answered`, () => stream.frames.some((f) => f.kind === "participants" || f.kind === "closed"));
        // (the room may have ended since: what somebody taken off had typed is refused by the save, on a timer of its own)
        if (!ed.room.isClosed) expect(stream.frames.filter((f) => f.kind === "closed"), `stays: ${NAMES[ed.person]} reconnected to an open room and was told it is over`).toEqual([]);
        else count("room ended while reconnecting");
      }
      return true;
    }

    /** Joins (and opens the stream); null for a person who may not. */
    async function join(person: number): Promise<Editor | null> {
      const res = await call(NAMES[person]!, "POST", "/join", { engines: ["eg-walker"] });
      if (banned.has(person)) {
        expect(res.status, `${NAMES[person]}, taken off, joined`).toBe(404);
        count("join refused");
        return null;
      }
      expect(res.status, `join of ${NAMES[person]}`).toBe(200);
      const joined = await res.json() as CollabJoin;
      expect(joined.can_edit).toBe(true);
      const room = collabRooms.roomOf(WS, note)!;
      watch(room);
      const door = {
        engine: { follows: joined.engine },
        join: () => ({ member: { client_id: joined.client_id }, version: joined.version, doc: joined.doc, history: joined.history }),
      } as unknown as Room;
      const ed: Editor = {
        person, clientId: joined.client_id, room, sim: new CollabEditorSim(NAMES[person]!, door), status: "dropped",
        stream: null, lastEventId: -1, since: joined.version, deletes: new Set(),
      };
      editors[person] = ed;
      await openStream(ed);
      return ed;
    }

    const inRoom = (ed: Editor | undefined): ed is Editor => ed !== undefined && ed.status !== "out";
    /** The person's editor in the room, joining if there is none; what an editor that is out still had goes back first. */
    async function seated(person: number): Promise<Editor | null> {
      const ed = editors[person];
      if (inRoom(ed)) return ed;
      if (ed) await handBack(ed);
      return join(person);
    }

    function typeWord(ed: Editor, at: number): void {
      const w = word();
      // now and then a new line with it, so saves from outside meet lines the room is changing and lines it is not
      ed.sim.type(Math.floor(at * (ed.sim.text.length + 1)), Math.floor(at * 997) % 5 === 0 ? `${w}\n` : w);
    }

    /** Sends the batch in flight, or the next one. `lose`: the answer does not arrive. */
    async function send(ed: Editor, lose = false): Promise<boolean> {
      const batch = ed.sim.resend() ?? ed.sim.nextBatch();
      if (!batch) return false;
      const carried = wordsIn(JSON.stringify(batch.changes));
      const carriedDeletes = deletesIn.get(batch) ?? [...ed.deletes];
      deletesIn.set(batch, carriedDeletes);
      const wasIn = inRoom(ed) && !ed.room.isClosed && !banned.has(ed.person);
      const res = await call(NAMES[ed.person]!, "POST", "/updates",
        { client_id: ed.clientId, version: batch.version, updates: batch.changes.map((changes) => ({ changes })) }, { "Idempotency-Key": batch.key });
      if (res.status === 200) {
        expect(banned.has(ed.person), `typing of ${NAMES[ed.person]}, who was taken off, was accepted`).toBe(false);
        for (const w of carried) accepted.set(w, ed.person);
        for (const w of carriedDeletes) { acceptedDeletes.set(w, ed.person); ed.deletes.delete(w); }
        if (lose) count("answer lost"); else ed.sim.answered();
        return true;
      }
      const why = (await res.json() as { error: string }).error;
      expect(wasIn && collabRooms.roomOf(WS, note) === ed.room && ed.room.memberOf(ed.clientId) !== null, `a member in an open room was refused: ${res.status} ${why}`).toBe(false);
      expect([403, 404, 409], `typing answered ${res.status} ${why}`).toContain(res.status);
      ed.status = "out";
      return false;
    }

    /** What an editor that is out still had, given back (the browser's way: roomLeave.ts). It is then finished with. */
    async function handBack(ed: Editor): Promise<void> {
      ed.sim.answered(); // whatever was in flight is part of the list again
      const batch = ed.sim.nextBatch();
      const changes = batch?.changes ?? [];
      const carried = wordsIn(JSON.stringify(changes));
      const res = await call(NAMES[ed.person]!, "POST", "/handback",
        { client_id: ed.clientId, version: batch?.version ?? 0, updates: changes.map((c) => ({ changes: c })) });
      editors[ed.person] = undefined;
      await ed.stream?.cancel();
      if (banned.has(ed.person)) {
        expect([403, 404], `a hand-back of ${NAMES[ed.person]}, who was taken off, answered ${res.status}`).toContain(res.status);
        count("hand-back refused");
        return;
      }
      expect(res.status, "hand-back").toBe(200);
      const { stored } = await res.json() as { stored: boolean };
      const fate = fates.get(ed.room)!;
      const known = !fate.forgotten && (fate.reason === null || fate.reason === "idle");
      if (known) expect(stored, `a room that still knows the editor did not take its hand-back (room: ${fate.reason ?? "open"})`).toBe(true);
      if (!stored) { count("hand-back unknown"); return; }
      count("hand-back stored");
      if (carried.length > 0) count("hand-back stored words");
      const kept = await keptNow();
      const body = await bodyNow();
      const { contested } = await conflicts();
      for (const w of carried) if (!deleted.has(w)) expect(kept.has(w), `handed back and said stored, not kept: ${show(w)}`).toBe(true);
      for (const w of ed.deletes) {
        if (contested.has(w)) continue;
        expect(body.includes(w), `a deletion handed back and said stored is not in the note: ${show(w)}`).toBe(false);
        gone.add(w);
      }
    }

    async function loseStream(ed: Editor): Promise<void> {
      const old = ed.stream;
      ed.stream = null;
      ed.status = "dropped";
      await old?.cancel();
      await tick();
    }

    async function everyRoomStored() { await Promise.all(storing.splice(0)); }

    /** What holds after any step. */
    async function observe(): Promise<void> {
      await tick();
      for (const ed of editors) {
        if (inRoom(ed) && !banned.has(ed.person) && !ed.room.isClosed) {
          expect(ed.room.memberOf(ed.clientId) !== null, `stays: ${NAMES[ed.person]} is no longer a member of their open room`).toBe(true);
        }
      }
      expect(failures.join("; ")).toBe("");
      for (const fate of fates.values()) if (fate.reason === "save_refused" && !fate.forgotten) { fate.forgotten = true; count("room failed"); await forgetUnstored(); }
      const { body, said } = await noteWithConflicts();
      const found = wordsIn(body);
      const set = new Set(found);
      const { aside, contested } = await conflicts();
      // A word may come to stand twice only where it is asked about: a short line split, both halves written in, beside the line as somebody else changed it.
      // In no version offered does a whole line stand again beside itself, or inside another: nobody wrote that.
      const fresh = said.slice(conflictsSeen).flat();
      conflictsSeen = said.length;
      for (const c of fresh) for (const version of [c.incoming, c.current]) {
        const lines = version.split("\n").map((l) => wordsIn(l)).filter((l) => l.length > 0 && !l.some((w) => undecidedTwice.has(w)));
        const again = lines.filter((l, i) => lines.some((o, k) => k !== i && l.every((w) => o.includes(w))));
        expect(again.map((l) => show(l.join(""))), `once: a version offered has a line twice: ${show(version)}`).toEqual([]);
      }
      const asked = new Set(fresh.flatMap((c) => wordsIn(c.incoming + c.current)));
      const twice = twiceIn(found);
      expect(twice.filter((w) => !undecidedTwice.has(w) && !asked.has(w)).map(show), `once: a word is in the note twice: ${show(body)}`).toEqual([]);
      undecidedTwice = new Set(twice);
      if (twice.length) count("undecided word twice");
      for (const w of set) {
        expect(typed.has(w), `once: a word nobody typed: ${show(w)}`).toBe(true);
        if (!contested.has(w)) expect(gone.has(w), `once: a deleted word came back: ${show(w)} in ${show(body)}`).toBe(false);
      }
      for (const w of must) if (!deleted.has(w)) expect(set.has(w) || aside.has(w), `kept: a word that was in the note is gone: ${show(w)} from ${show(body)}`).toBe(true);
      for (const w of set) if (!deleted.has(w)) must.add(w);
      for (const c of cutOff) {
        for (const w of wordsIn(c.stream.raw)) expect(c.allowed.has(w), `cut off: ${c.who} was sent ${show(w)}, typed after they were taken off`).toBe(true);
      }
    }

    /** A quiet point: everyone connected has sent and received everything, and the room has stored. */
    async function check(): Promise<void> {
      await everyRoomStored();
      for (const ed of editors) {
        if (!inRoom(ed)) continue;
        if (ed.status === "dropped") await openStream(ed);
      }
      for (let round = 0; round < 6; round++) {
        let moved = false;
        for (const ed of editors) if (inRoom(ed)) moved = (await send(ed)) || moved;
        await collabRooms.reactionsSettled();
        await tick();
        for (const ed of editors) while (inRoom(ed) && ed.sim.deliver()) moved = true;
        if (!moved) break;
      }
      const room = collabRooms.roomOf(WS, note);
      if (room) {
        await room.flush();
        await collabRooms.reactionsSettled();
      }
      await observe();
      const now = collabRooms.roomOf(WS, note);
      if (now) {
        for (const ed of editors) {
          if (!inRoom(ed) || ed.room !== now) continue;
          await waitFor(() => `converge: ${NAMES[ed.person]}'s screen ${show(ed.sim.text)} is the room's ${show(now.text)}`,
            () => { while (ed.sim.deliver()); return ed.sim.text === now.text || ed.status === "out"; });
          if (ed.status === "out") continue;
          count("screen compared");
        }
        const body = await bodyNow();
        expect(show(body), "stored: the note after the room stored").toBe(show(now.text));
        count("note compared");
      }
      const body = await bodyNow();
      const kept = await keptNow();
      const { contested } = await conflicts();
      for (const [w] of accepted) if (!deleted.has(w)) expect(kept.has(w), `kept: the room accepted ${show(w)} and it is not in the note ${show(body)}`).toBe(true);
      for (const [w] of acceptedDeletes) {
        if (contested.has(w)) continue;
        expect(body.includes(w), `once: the room accepted the deletion of ${show(w)} and the note still has it`).toBe(false);
        gone.add(w);
      }
      accepted.clear();
      acceptedDeletes.clear();
      for (const c of cutOff.splice(0)) {
        await waitFor(`${c.who}'s stream ends`, () => c.stream.done);
        expect(c.stream.frames.some((f) => f.kind === "closed"), `cut off: ${c.who} was not told`).toBe(true);
        for (const w of wordsIn(c.stream.raw)) expect(c.allowed.has(w), `cut off: ${c.who} was sent ${show(w)}`).toBe(true);
      }
    }

    async function emptyRoom(): Promise<void> {
      await everyRoomStored();
      const room = collabRooms.roomOf(WS, note);
      if (!room) return;
      collabRooms.timing.closeGraceMs = 1;
      try {
        for (const ed of editors) {
          if (!inRoom(ed)) continue;
          expect((await call(NAMES[ed.person]!, "POST", "/leave", { client_id: ed.clientId })).status).toBe(200);
          await loseStream(ed);
          ed.status = "out";
        }
        // whoever is still listed (joined to watch, or left behind) goes too
        for (const id of room.memberIds()) collabRooms.leave(WS, note, id);
        await room.flush();
        await waitFor("an empty room closes", () => room.isClosed);
        count("room closed empty");
      } finally { collabRooms.timing.closeGraceMs = 600_000; }
    }

    async function restart(clean: boolean): Promise<void> {
      await everyRoomStored();
      await collabRooms.reactionsSettled();
      const conflictsBefore = await conflictCount();
      if (clean) await collabRooms.flushAll(); // the stop signal: store what the rooms hold, then end
      // a flush may have ended a room (an author taken off): read that before the memory goes
      await observe();
      if (!clean) await forgetUnstored();
      const room = collabRooms.roomOf(WS, note);
      for (const fate of fates.values()) fate.forgotten = true;
      collabRooms.closeAll("replaced");
      await tick();
      for (const ed of editors) if (ed) ed.status = "out";
      if (clean) {
        const body = await bodyNow();
        const kept = await keptNow();
        // (when this very store met an outside save on the same line, the note is what the merge made, not the room's text)
        if (room && (await conflictCount()) === conflictsBefore) expect(show(body), "stored: the note after a clean stop").toBe(show(room.text));
        for (const [w] of accepted) if (!deleted.has(w)) expect(kept.has(w), `kept: lost in a clean stop: ${show(w)}`).toBe(true);
        await forgetUnstored();
      }
    }

    /** A save from outside the room, at `at` (0 to 1) of the note. */
    async function outsideSave(at: number): Promise<void> {
      const before = await bodyNow();
      const w = word();
      const pos = Math.floor(at * (before.length + 1));
      await updateNode(WS, note, { markdown: before.slice(0, pos) + w + before.slice(pos) }, { actor: owner, baseMarkdown: before });
      accepted.set(w, -1);
      if ((await bodyNow()).includes(w)) must.add(w);
      else count("outside word kept aside");
    }

    /** Somebody who is still on the note types and sends. */
    async function somebodyElseTypes(person: number): Promise<void> {
      const other = NAMES.findIndex((_, i) => i !== person && !banned.has(i));
      const by = await seated(other);
      if (by) { typeWord(by, 0.5); await send(by); }
      await tick();
    }

    /** Changes what `person` may do, and holds `stream` to the words there were before. */
    async function changeAccess(person: number, permission: "suggest" | null, stream: Stream, room: Room): Promise<void> {
      await tick();
      // sent while they were still on the note (a word since deleted is in an old frame and nowhere else)
      const sent = wordsIn(stream.raw);
      banned.add(person);
      await setMember(owner, WS, spaceId, people[person]!.id, permission);
      // what was on its way before the change committed may still arrive; nothing typed from here on
      const allowed = new Set<string>([...sent, ...must, ...accepted.keys(), ...wordsIn(await bodyNow()), ...wordsIn(room.text)]);
      cutOff.push({ who: NAMES[person]!, stream, allowed });
    }

    /** Someone lowered to suggesting comes back to watch, is sent what is typed, and is then taken off altogether. */
    async function takeOffWatcher(person: number): Promise<void> {
      const res = await call(NAMES[person]!, "POST", "/join", { engines: ["eg-walker"] });
      expect(res.status, `${NAMES[person]} may still watch`).toBe(200);
      const joined = await res.json() as CollabJoin;
      expect(joined.can_edit).toBe(false);
      const room = collabRooms.roomOf(WS, note)!;
      watch(room);
      const opened = await call(NAMES[person]!, "GET", streamPath(joined.client_id, joined.version));
      expect(opened.status).toBe(200);
      const stream = readStream(person, opened);
      await somebodyElseTypes(person);
      await waitFor(`${NAMES[person]}, watching, is sent something`, () => stream.frames.some((f) => f.kind === "updates"));
      await changeAccess(person, null, stream, room);
      await somebodyElseTypes(person);
      count("watcher taken off");
    }

    /** `first`: which of the things that happen right after goes first (each would put the person out by itself, hiding the others). */
    async function takeOff(person: number, lower: boolean, settle: boolean, first: number): Promise<boolean> {
      if (banned.has(person) || banned.size >= NAMES.length - 2) return false;
      const ed = await seated(person);
      expect(ed, "a person not taken off could not join").not.toBeNull();
      if (!ed || ed.status !== "live") return false;
      await changeAccess(person, lower ? "suggest" : null, ed.stream!, ed.room);
      if (settle) await collabRooms.reactionsSettled();
      const next = [
        // somebody else types
        () => somebodyElseTypes(person),
        // a save lands from outside the room
        async () => { await outsideSave(0.5); await tick(); },
        // this person tries to open the stream again (which would replay what was typed since)
        async () => {
          const again = await call(NAMES[person]!, "GET", streamPath(ed.clientId, ed.since));
          await again.body?.cancel().catch(() => {});
          expect([403, 404, 409], `${NAMES[person]}, taken off, reopened the stream: ${again.status}`).toContain(again.status);
          count("stream refused after being taken off");
        },
        // this person types on, whatever their screen was told
        async () => {
          typeWord(ed, 0.5);
          expect(await send(ed), `typing of ${NAMES[person]}, who was taken off, was taken`).toBe(false);
          count("typing refused after being taken off");
        },
      ];
      for (let i = 0; i < next.length; i++) await next[(first + i) % next.length]!();
      count(lower ? "lowered to suggesting" : "taken off");
      if (lower) await takeOffWatcher(person);
      return true;
    }

    async function step([kind, who, a, b]: Step): Promise<boolean> {
      switch (kind) {
        case "join": {
          if (inRoom(editors[who])) return false;
          return (await seated(who)) !== null;
        }
        case "type": {
          // an editor that is out keeps being typed into: words on the device, for the hand-back
          const ed = editors[who] ?? await join(who);
          if (!ed) return false;
          typeWord(ed, a);
          if (ed.status !== "live") count(`typed while ${ed.status}`);
          return true;
        }
        case "delete": {
          const ed = editors[who];
          if (!ed) return false;
          const words = [...ed.sim.text.matchAll(WORD)];
          if (words.length === 0) return false;
          const hit = words[Math.floor(a * words.length)]!;
          ed.sim.type(hit.index, "", 1);
          ed.deletes.add(hit[0]);
          deleted.add(hit[0]);
          return true;
        }
        case "send": return inRoom(editors[who]) ? send(editors[who]!) : false;
        case "lostAnswer": {
          const ed = await seated(who);
          if (!ed) return false;
          if (!ed.sim.resend()) typeWord(ed, a);
          if (!(await send(ed, true))) return false;
          // the same batch again with the same key, now or after others have typed
          if (b < 0.5) await send(ed);
          return true;
        }
        case "receive": {
          const ed = editors[who];
          if (!ed || ed.sim.inbox.length === 0) return false;
          for (let n = 1 + Math.floor(a * 4); n > 0 && ed.sim.deliver(); n--);
          return true;
        }
        case "drop": {
          const ed = await seated(who);
          if (!ed || ed.status !== "live") return false;
          await loseStream(ed);
          // a word typed with the stream gone, so every run that drops has one to hand over on reconnect
          typeWord(ed, b);
          count("typed while dropped");
          return true;
        }
        case "reconnect": {
          const ed = await seated(who);
          if (!ed) return false;
          if (ed.status === "live") await loseStream(ed);
          // somebody else types while this one is away
          const by = editors.find((e) => e !== ed && inRoom(e) && !banned.has(e.person));
          if (by) { typeWord(by, b); await send(by); }
          return openStream(ed);
        }
        case "expire": {
          const ed = await seated(who);
          if (!ed || ed.status !== "live") return false;
          typeWord(ed, a); // typed as the network went
          collabRooms.timing.reconnectGraceMs = 1;
          try {
            await loseStream(ed);
            await waitFor("a member whose stream stayed gone is put out", () => ed.room.isClosed || ed.room.memberOf(ed.clientId) === null);
          } finally { collabRooms.timing.reconnectGraceMs = 600_000; }
          ed.status = "out";
          return true;
        }
        case "comeBack": {
          let ed = editors.find((e) => e && e.status === "out" && !banned.has(e.person));
          if (!ed) {
            if (!(await step(["expire", who, a, b]))) return false;
            ed = editors[who]!;
          }
          if (b < 0.5) typeWord(ed, b);
          if (a < 0.5) while (ed.sim.deliver());
          const person = ed.person;
          await handBack(ed);
          await join(person);
          return true;
        }
        case "leave": {
          const ed = editors[who];
          if (!inRoom(ed)) return false;
          expect((await call(NAMES[who]!, "POST", "/leave", { client_id: ed.clientId })).status).toBeLessThan(500);
          await loseStream(ed);
          ed.status = "out";
          return true;
        }
        case "emptyRoom": await seated(who); await emptyRoom(); return true;
        case "remove": return takeOff(who, a < 0.3, b < 0.3, Math.floor(a * 1000) % 4);
        case "readmit": {
          if (banned.size === 0) { if (!(await takeOff(who, a < 0.3, b < 0.5, Math.floor(b * 1000) % 4))) return false; }
          // nothing of a room that knew them stays half checked across the change back
          await check();
          const back = [...banned][Math.floor(a * banned.size)]!;
          const old = editors[back];
          await setMember(owner, WS, spaceId, people[back]!.id, "edit");
          banned.delete(back);
          if (old) await handBack(old);
          expect(await join(back), "let back in, could not join").not.toBeNull();
          return true;
        }
        case "external": {
          // half the time while the room is storing
          const room = collabRooms.roomOf(WS, note);
          if (room && b < 0.5) storing.push(room.flush());
          await outsideSave(a);
          if (b > 0.7) await collabRooms.reactionsSettled();
          return true;
        }
        case "store": {
          const room = collabRooms.roomOf(WS, note);
          if (!room || !room.hasPendingEdits()) return false;
          const run = room.flush();
          if (a < 0.5) await run; else storing.push(run);
          return true;
        }
        case "restartClean": await seated(who); await restart(true); return true;
        case "restartCrash": await seated(who); await restart(false); return true;
        case "check": await check(); return true;
      }
    }

    const done: Step[] = [];
    try {
      for (const next of steps) {
        done.push(next);
        if (await step(next)) count(next[0]);
        await observe();
      }
      await check();
      // everyone who is out brings back what they had, and a newcomer reads the same note
      for (const ed of editors) if (ed && ed.status === "out" && !banned.has(ed.person)) await handBack(ed);
      await check();
      if (sawConflict) count("a conflict with an outside save");
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n\nat step ${done.length}: ${JSON.stringify(done.at(-1))}\nsteps (replay: COLLAB_ROOM_TRACE): ${JSON.stringify(done)}`, { cause: error });
    } finally {
      await Promise.allSettled(storing);
      await collabRooms.reactionsSettled();
      collabRooms.closeAll("replaced");
      for (const ed of editors) await ed?.stream?.cancel();
      for (const person of banned) await setMember(owner, WS, spaceId, people[person]!.id, "edit");
    }
  }

  const seed = seedFrom("COLLAB_ROOM_SEED");
  const runs = Math.max(2, Math.ceil(PROPS_RUNS / 40));
  const trace = process.env.COLLAB_ROOM_TRACE;

  it.each(["ot", "eg-walker"])("a word deleted in the room stays deleted when a save from outside changed text next to it, engine %s", async (engine) => {
    process.env.ONDEN_COLLAB_ENGINE = engine;
    await play([
      ["external", 1, 0.341, 0.064], ["comeBack", 3, 0.139, 0.249], ["external", 2, 0.792, 0.995], ["type", 3, 0.953, 0.805],
      ["type", 0, 0.16, 0.325], ["lostAnswer", 0, 0.41, 0.491], ["comeBack", 2, 0.593, 0.5], ["emptyRoom", 3, 0.625, 0.38],
      ["expire", 3, 0.869, 0.885], ["delete", 0, 0.206, 0.005], ["reconnect", 3, 0.996, 0.538], ["delete", 3, 0.083, 0.243],
      ["comeBack", 0, 0.944, 0.12],
    ]);
  });

  // The batch resent after a lost answer was made before the delete, so the room has not accepted the deletion: it goes with the hand-back.
  it.each(["ot", "eg-walker"])("a resent batch does not carry what was deleted after it was made, engine %s", async (engine) => {
    process.env.ONDEN_COLLAB_ENGINE = engine;
    await play([["lostAnswer", 3, 0.442, 0.746], ["delete", 3, 0.782, 0.507], ["send", 3, 0.532, 0.005], ["emptyRoom", 0, 0.31, 0.363]]);
  });

  it(trace ? "replays the given steps" : `keeps every word through ${runs} random runs, both merge engines`, async () => {
    if (trace) {
      const steps = JSON.parse(existsSync(trace) ? readFileSync(trace, "utf8") : trace) as Step[];
      process.env.ONDEN_COLLAB_ENGINE = process.env.COLLAB_ROOM_ENGINE ?? "ot";
      await play(steps);
      return;
    }
    for (let run = 0; run < runs; run++) {
      const engine = run % 2 === 0 ? "ot" : "eg-walker";
      process.env.ONDEN_COLLAB_ENGINE = engine;
      try { await play(generate(seed + run, 110)); }
      catch (error) {
        throw new Error(`${(error as Error).message}\n\nreplay: COLLAB_ROOM_SEED=${seed} PROPS_RUNS=${PROPS_RUNS} (run ${run}, engine ${engine}; with a trace set COLLAB_ROOM_ENGINE=${engine})`, { cause: error });
      }
    }
    const names = [...KINDS, "taken off", "lowered to suggesting", "stream refused after being taken off", "typing refused after being taken off", "watcher taken off", "answer lost", "typed while out", "typed while dropped", "hand-back stored words", "screen compared", "note compared", "room closed empty"];
    process.stdout.write(`[collab random] ${[...happened].sort().map(([k, n]) => `${k}=${n}`).join(" ")}\n`);
    expect(names.filter((n) => !happened.get(n)), "never happened in any run").toEqual([]);
  }, runs * 30_000);
});
