// Two or three editors type, delete, send late, send twice and lose answers while the note is also saved from elsewhere and
// the room stores what it has. However it falls out, everyone ends with the same text, and it is the text in the note.
// (SEEDS=2500 runs more; 2500 seeds pass.)

import { beforeEach, describe, expect, it } from "vitest";
import { createRoomEngine } from "./engine.js";
import type { CollabEngineKind } from "../../services/collabFlag.js";
import { threeWayMergeBody } from "../../services/eventLog/bodyMerge.js";
import { collabWork, Room, type RoomStore } from "./room.js";
import { CollabEditorSim } from "../../test/helpers/collabEditor.js";
import { PROPS_SEED } from "../../test/helpers/propsConfig.js";

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = ["a", "b", "c", " ", "\n", "注", "音", "ㄅ", "- [ ] ", "x"];
type Batch = NonNullable<ReturnType<CollabEditorSim["nextBatch"]>>;
type Knobs = { external: boolean; flush: boolean; resend: boolean; ordinary?: boolean };
let kind: CollabEngineKind = "ot";

async function simulate(seed: number, knobs: Knobs = { external: true, flush: true, resend: true, ordinary: true }): Promise<void> {
  const rnd = prng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const int = (n: number) => Math.floor(rnd() * n);

  const note = { body: "line one\n\nline two\n\n- [ ] task", eventId: 1000 };
  const store: RoomStore = {
    async write({ base, text }) {
      // Like updateNode: a save made from a text the note has since left is merged with what the note holds now; lines both
      // sides changed are not merged, the writer's text stays (and the other side goes to the inbox).
      let result = text;
      if (base !== note.body) {
        const merged = threeWayMergeBody(base, text, note.body);
        result = merged.clean ? merged.merged : text;
      }
      note.body = result;
      note.eventId++;
      return { markdown: result, eventId: String(note.eventId) };
    },
  };
  const room = new Room("n", note.body, String(note.eventId), store, { idleFlushMs: 60_000, maxFlushMs: 60_000 }, 1_000_000, createRoomEngine(kind, note.body, { maxLength: 1_000_000 }));
  const clients = Array.from({ length: 2 + int(2) }, (_, i) => new CollabEditorSim(`u${i}`, room));
  const pool: { client: CollabEditorSim; batch: Batch }[] = [];
  let flushes: Promise<void>[] = [];

  const send = (c: CollabEditorSim, again = false) => {
    const batch = again ? c.resend() : c.nextBatch();
    if (batch) pool.push({ client: c, batch });
  };
  const arrive = (i: number) => {
    const [m] = pool.splice(i, 1);
    if (!m) return;
    collabWork.clear(); // (this test is about where the text lands: on a loaded machine these batches take more than a person's share of a second)
    const r = room.submit(m.client.clientId, m.batch.version, m.batch.changes, m.batch.key);
    // The answer reaches the client, or is lost (then it sends the batch again with the same key).
    if (r.ok && rnd() > 0.3 && m.client.inFlight?.key === m.batch.key) m.client.answered();
    // A refusal would mean the room could not place it: with these editors that must not happen.
    expect(r.ok, `seed ${seed}: ${JSON.stringify(r)}`).toBe(true);
  };
  const elsewhere = () => {
    // The note is saved from another path, based on what the note holds.
    const at = int(note.body.length + 1);
    const next = rnd() < 0.5 ? note.body.slice(0, at) + pick(["AI ", "[x]", "\nnew\n"]) + note.body.slice(at) : note.body.replace("- [ ]", "- [x]");
    if (next === note.body) return;
    note.body = next;
    note.eventId++;
    void room.external(next, String(note.eventId));
  };

  // Someone who left the room saves what their editor showed (the room's text now) the ordinary way, before the room stored it.
  const savedByALeaver = () => {
    const text = room.text;
    if (text === note.body) return;
    note.body = text;
    note.eventId++;
    void room.external(text, String(note.eventId));
  };

  for (let step = 0; step < 220; step++) {
    const c = pick(clients);
    const roll = rnd();
    if (roll < 0.34) {
      const at = int(c.state.doc.length + 1);
      if (rnd() < 0.3 && c.state.doc.length > 0) c.type(at, "", 1 + int(3));
      else c.type(at, pick(ALPHABET) + (rnd() < 0.3 ? pick(ALPHABET) : ""));
    } else if (roll < 0.52) c.deliver();
    else if (roll < 0.64) send(c);
    else if (roll < 0.78 && pool.length) arrive(int(pool.length));
    else if (roll < 0.84 && c.inFlight) { if (knobs.resend) send(c, true); }
    else if (roll < 0.88) { if (knobs.external) { if (knobs.ordinary && rnd() < 0.5) savedByALeaver(); else elsewhere(); } }
    else if (roll < 0.93) { if (knobs.flush) flushes.push(room.flush()); }
    else await Promise.resolve();
  }

  // Everything settles: resend, deliver, store, until nothing moves.
  for (let round = 0; round < 60; round++) {
    let moved = false;
    for (const c of clients) {
      if (c.inFlight) { send(c, true); moved = true; }
      else { const b = c.nextBatch(); if (b) { pool.push({ client: c, batch: b }); moved = true; } }
    }
    while (pool.length) { arrive(int(pool.length)); moved = true; }
    for (const c of clients) { if (c.inFlight) c.answered(); while (c.deliver()) moved = true; }
    await Promise.all(flushes); flushes = [];
    await room.flush();
    await Promise.resolve();
    if (!moved && clients.every((c) => !c.inFlight && c.inbox.length === 0)) break;
  }

  for (const c of clients) expect(c.text, `seed ${seed}: ${c.name} and the room`).toBe(room.text);
  expect(note.body, `seed ${seed}: the note holds what the room holds`).toBe(room.text);
  expect(room.stored).toBe(room.text);
  expect(room.hasPendingEdits()).toBe(false);
}

describe.each(["ot", "eg-walker"] as const)("convergence, engine %s", (of) => {
  beforeEach(() => { kind = of; });

  it("random typing, late and repeated sends, lost answers and outside saves end in one text, equal to the note's", async () => {
    const count = Number(process.env.CONVERGENCE_SEEDS ?? process.env.SEEDS ?? 150); // CONVERGENCE_SEEDS: the mutation gate draws fewer, for this file only
    for (let i = 0; i < count; i++) await simulate(PROPS_SEED + i);
  }, 120_000);

  it.each([
    ["typing alone", { external: false, flush: false, resend: false }],
    ["typing with stores", { external: false, flush: true, resend: true }],
    ["typing with saves from elsewhere", { external: true, flush: false, resend: true }],
  ])("each part alone holds too: %s", async (_name, knobs) => {
    for (let i = 0; i < 60; i++) await simulate(PROPS_SEED + i, knobs);
  }, 60_000);
});
