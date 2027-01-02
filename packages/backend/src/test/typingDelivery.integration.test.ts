// A save that carries `typing` (services/typingDelivery.ts): the edits a page recorded while no live-editing room was taking them are saved once,
// however often and however late they are delivered, or not at all. Through the real room (engine B), the real save and PostgreSQL.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { LiveEdit, ReplicaSnapshot } from "@onden/markdown/replay";
import { Hono } from "hono";
import { pool, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { updateNode } from "../services/nodeUpdate.js";
import { saveWithTyping } from "../services/typingDelivery.js";
import { linkShownText } from "../spine/historyLayer.js";
import { readTypingMarks, type TypingDelivery } from "../spine/typingMarks.js";
import { sha256Hex } from "../utils.js";
import { putBlob } from "../services/blobs.js";
import type { ActorCtx } from "../types.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { collabWork } from "../modules/collab/room.js";
import { collabModule } from "../modules/collab/index.js";
import { registerModuleEffects } from "../modules/index.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { workspaceSwitch } from "./helpers/workspaceSwitch.js";

vi.mock("../services/workspaceId.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

const today = () => new Date().toISOString().slice(0, 10);
type Op = [at: number, removed: number, text: string];
/** `writer`'s edits from its `from`-th, one after another, made on `parents`. */
const typed = (writer: string, ops: Op[], parents: string[] = [], from = 1): LiveEdit[] =>
  ops.map((op, i) => ({ id: `${writer}:${from + i}`, parents: i === 0 ? parents : [`${writer}:${from + i - 1}`], ops: [op] }));
const apply = (text: string, ops: Op[]) => ops.reduce((t, [at, removed, ins]) => t.slice(0, at) + ins + t.slice(at + removed), text);
/** A delivery of typing that was never in a room, made on `base`. */
const offline = (writer: string, base: string, edits: LiveEdit[], after: string[] = [], born = today()): TypingDelivery => ({
  writer, after, record: { base, heads: [], edits, born: Object.fromEntries([writer, ...after].map((w) => [w, born])) },
});
const count = (text: string, word: string) => text.split(word).length - 1;

describe.skipIf(!isTestDb)("a save that carries typing", () => {
  const { join, submit, roomOf, closeAll, listen, stopListening, handBack } = collabRooms;
  let ws = "";
  let ann: ActorCtx, bo: ActorCtx;
  const savedEngine = process.env.ONDEN_COLLAB_ENGINE;
  const closeGrace = collabRooms.timing.closeGraceMs;

  const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  /** A note that has a version of `markdown`, as every note written through the app does. */
  const newNote = async (markdown: string) => {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Delivered',$2,'') RETURNING id::text`,
      [ws, randomUUID()])).rows[0]!.id;
    await updateNode(ws, id, { markdown }, { actor: ann });
    return id;
  };
  const save = (id: string, markdown: string, base: string, who = ann) => updateNode(ws, id, { markdown }, { actor: who, baseMarkdown: base });
  const deliver = (id: string, delivery: TypingDelivery, screen: string, who = ann) =>
    saveWithTyping(ws, id, { markdown: screen }, delivery, screen, { actor: who });
  const refused = async (promise: Promise<unknown>) => promise.then(() => "saved", (e: { message?: string }) => e.message);

  const enter = (who: ActorCtx, id: string) => join(who, ws, id, () => {}, { follows: ["eg-walker"], admit: null });
  /** An engine-B editor in the note's room: what it was given at join, and what it has typed since. */
  async function page(who: ActorCtx, id: string) {
    const joined = await enter(who, id);
    const history = joined.history as ReplicaSnapshot;
    const named = new Set(history.edits.flatMap((e) => e.parents));
    let heads = history.edits.length === 0 ? history.heads : history.edits.map((e) => e.id).filter((e) => !named.has(e));
    const own: LiveEdit[] = [];
    let screen = joined.doc;
    const client = joined.client_id;
    return {
      client,
      get screen() { return screen; },
      type(...ops: Op[]) {
        for (const op of ops) {
          const edit = { id: `${client}:${own.length + 1}`, parents: heads, ops: [op] };
          own.push(edit);
          heads = [edit.id];
          screen = apply(screen, [op]);
        }
      },
      /** The room takes the edits not sent yet (without storing them). */
      async send(from = 0) {
        collabWork.clear();
        await submit(who, ws, id, client, roomOf(ws, id)!.engine.version, own.slice(from).map((changes) => ({ changes })), undefined);
      },
      delivery(): TypingDelivery {
        const born = joined.typing!.born;
        return {
          writer: client, after: [], room: { epoch: joined.typing!.epoch, version: joined.version },
          record: { base: history.base, heads: history.heads, edits: [...history.edits, ...own], born },
        };
      },
    };
  }

  beforeAll(async () => {
    process.env.ONDEN_COLLAB_ENGINE = "eg-walker";
    // Its own workspace: afterAll takes its accounts away, and other files sign in with the default one's.
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Typing delivery', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    workspaceSwitch.ws = ws;
    ann = await persistActor(ws, { id: "", name: "ann", role: "editor", type: "human" });
    bo = await persistActor(ws, { id: "", name: "bo", role: "editor", type: "human" });
    registerModuleEffects(collabModule);
    listen();
  });
  afterEach(async () => { await collabRooms.reactionsSettled(); closeAll(); collabRooms.timing.closeGraceMs = closeGrace; });
  afterAll(async () => {
    stopListening();
    closeAll();
    await awaitAllDispatchers();
    if (savedEngine === undefined) delete process.env.ONDEN_COLLAB_ENGINE; else process.env.ONDEN_COLLAB_ENGINE = savedEngine;
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
    await deleteWorkspaceActors(ws);
  });

  it("the server stored `oen`, restarted, and the page delivers `one`: only `one`, delivered once or twice", async () => {
    const id = await newNote("note ");
    const a = await page(ann, id);
    a.type([5, 0, "o"], [6, 0, "e"], [7, 0, "n"]);
    await a.send();
    await roomOf(ws, id)!.flush();
    a.type([6, 1, ""], [7, 0, "e"]);
    closeAll();
    const first = await deliver(id, a.delivery(), a.screen);
    expect(await bodyOf(id)).toBe("note one");
    expect(first.typingTaken).toEqual({ writer: a.client, n: 5 });
    const again = await deliver(id, a.delivery(), a.screen);
    expect([again.typingTaken, await bodyOf(id)]).toEqual([{ writer: a.client, n: 5 }, "note one"]);
  });

  it("a paragraph somebody had saved, deleted here, is gone after the delivery", async () => {
    const id = await newNote("mine\n\nbo's words");
    await deliver(id, offline("w1", "mine\n\nbo's words", typed("w1", [[4, 12, ""]])), "mine");
    expect(await bodyOf(id)).toBe("mine");
  });

  it("an earlier writer not delivered yet: the later record is told to wait, then both are saved once", async () => {
    const id = await newNote("note");
    const old = typed("w1", [[4, 0, " one"]]);
    const next = offline("w2", "note", [...old, ...typed("w2", [[8, 0, " two"]], ["w1:1"])], ["w1"]);
    const error = await deliver(id, next, "note one two").then(() => null, (e: unknown) => e as { message: string; waiting: string[] });
    expect([error?.message, error?.waiting, await bodyOf(id)]).toEqual(["typing_out_of_order", ["w1"], "note"]);
    await deliver(id, offline("w1", "note", old), "note one");
    await deliver(id, next, "note one two");
    expect(await bodyOf(id)).toBe("note one two");
  });

  it("an earlier writer whose one edit never reached the device: the new one is told to wait, nothing doubled", async () => {
    const id = await newNote("note");
    const next = offline("w2", "note", typed("w2", [[4, 0, " two"]], ["w1:1"]), ["w1"]);
    expect(await refused(deliver(id, next, "note one two"))).toBe("typing_out_of_order");
    expect(await bodyOf(id)).toBe("note");
  });

  it("a record that does not draw the screen is saved whole only where nothing of it can be in the note, and ends its writer", async () => {
    const id = await newNote("note");
    const lost = offline("w1", "note", typed("w1", [[4, 0, " alpha"]]));
    const saved = await deliver(id, lost, "note alpha beta");
    expect([saved.typingTaken, await bodyOf(id)]).toEqual([null, "note alpha beta"]);
    // the page's next record follows it, or names it again: neither is used
    const after = offline("w2", "note alpha beta", typed("w2", [[15, 0, " more"]], ["w1:1"]), ["w1"]);
    expect(await refused(deliver(id, after, "note alpha beta more"))).toBe("typing_unusable");
    expect(await refused(deliver(id, lost, "note alpha beta"))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note alpha beta");
  });

  it.each([
    ["after a reload that followed it", { after: ["w0"] }],
    ["out of a room", { room: { epoch: "gone", version: 0 } }],
  ])("a record that does not draw the screen, %s, is refused", async (_what, extra) => {
    const id = await newNote("note");
    await deliver(id, offline("w0", "note", typed("w0", [[4, 0, " zero"]])), "note zero");
    const record = typed("w1", [[0, 0, "a "]], "after" in extra ? ["w0:1"] : []);
    const delivery = { ...offline("w1", "note zero", [...("after" in extra ? typed("w0", [[4, 0, " zero"]]) : []), ...record], "after" in extra ? ["w0"] : []), ..."room" in extra ? { room: extra.room } : {} };
    expect(await refused(deliver(id, delivery, "a note zero and more"))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note zero");
  });

  it("the answer was lost and the last edit never reached the device: the shorter record is refused, not put in again", async () => {
    const id = await newNote("note");
    await deliver(id, offline("w1", "note", typed("w1", [[4, 0, " one"], [8, 0, " two"]])), "note one two");
    expect(await refused(deliver(id, offline("w1", "note", typed("w1", [[4, 0, " one"]])), "note one two"))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note one two");
  });

  it("another person's login delivering the same record is refused, also after the passage was changed", async () => {
    const id = await newNote("note");
    const record = offline("w1", "note", typed("w1", [[4, 0, " mine"]]));
    await deliver(id, record, "note mine");
    await save(id, "note mine changed", "note mine");
    expect(await refused(deliver(id, record, "note mine", bo))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note mine changed");
  });

  it("a record that carries another editor's words saves and marks them: their writer's own delivery adds nothing", async () => {
    const id = await newNote("note");
    const theirs = typed("w1", [[4, 0, " theirs"]]);
    const mine = typed("w2", [[11, 0, " mine"]], ["w1:1"]);
    const record = offline("w2", "note", [...theirs, ...mine]);
    record.record.born.w1 = today();
    await deliver(id, { ...record, carry: true }, "note theirs mine", bo);
    expect(await bodyOf(id)).toBe("note theirs mine");
    // another login than the one that carried them in
    await deliver(id, offline("w1", "note", theirs), "note theirs");
    expect(await bodyOf(id)).toBe("note theirs mine");
  });

  it("a room's record whose editor typed nothing after its stored text saves the words it carries", async () => {
    const id = await newNote("note");
    // w2's own first edit is in the text the record starts on; the record holds only what another typed since
    await deliver(id, offline("w2", "note", typed("w2", [[4, 0, " mine"]])), "note mine");
    const theirs = typed("w1", [[9, 0, " theirs"]]);
    const record = offline("w2", "note mine", theirs);
    record.record.born.w1 = today();
    const room = { epoch: "gone", version: 1 };
    await deliver(id, { ...record, carry: true, room }, "note mine theirs");
    expect(await bodyOf(id)).toBe("note mine theirs");
  });

  it("a record that takes over another login's writer is refused", async () => {
    const id = await newNote("note");
    await deliver(id, offline("wA", "note", typed("wA", [[4, 0, " mine"]])), "note mine");
    const record = offline("wB", "note", [...typed("wA", [[4, 0, " mine"]]), ...typed("wB", [[9, 0, " too"]], ["wA:1"])], ["wA"]);
    expect(await refused(deliver(id, record, "note mine too", bo))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("another person's login is refused while the room of the record is still open", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    await page(bo, id);
    a.type([4, 0, " mine"]);
    await a.send();
    expect(await refused(deliver(id, a.delivery(), a.screen, bo))).toBe("typing_unusable");
    expect(count(await bodyOf(id), "mine")).toBe(1);
  });

  it("a view of two versions, tied to the note only by having been shown, is a start a record can be made on", async () => {
    const id = await newNote("note");
    const view = "note\n\nshown only";
    await putBlob(view);
    expect(await refused(deliver(id, offline("w1", view, typed("w1", [[0, 0, "a "]])), `a ${view}`))).toBe("typing_unusable");
    await linkShownText(ws, id, sha256Hex(view));
    await deliver(id, offline("w1", view, typed("w1", [[0, 0, "a "]])), `a ${view}`);
    expect(await bodyOf(id)).toContain("a note");
  });

  it("an outside save (an AI edit) taken into the room, then a restart: the page's change to that passage is saved", async () => {
    const id = await newNote("first\n\nsecond");
    const bystander = await page(bo, id);
    stopListening();
    const outside = await save(id, "first rewritten\n\nsecond", "first\n\nsecond", bo);
    listen();
    await roomOf(ws, id)!.external("first rewritten\n\nsecond", outside.eventId!);
    expect(bystander.client).toBeTruthy();
    const a = await page(ann, id);
    a.type([a.screen.indexOf("rewritten") + 9, 0, " by me"]);
    closeAll();
    await deliver(id, a.delivery(), a.screen);
    expect(await bodyOf(id)).toBe("first rewritten by me\n\nsecond");
  });

  it.each([["on the same line", [5, 0, " beta"] as Op], ["in a new paragraph", [5, 0, "\n\nbeta"] as Op]])(
    "the room holds `alpha` and has not stored it, the save delivers more %s: `alpha` once", async (_where, more) => {
      const id = await newNote("");
      const a = await page(ann, id);
      const other = await page(bo, id);
      a.type([0, 0, "alpha"]);
      await a.send();
      a.type(more);
      await deliver(id, a.delivery(), a.screen);
      expect(await bodyOf(id)).toBe(a.screen);
      expect(other.client).toBeTruthy();
      expect(roomOf(ws, id)!.text).toBe(a.screen);
    });

  it("after a restart a new room is already open: the old record is saved once", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    a.type([4, 0, " mine"]);
    await a.send();
    await roomOf(ws, id)!.flush();
    closeAll();
    await page(bo, id);
    a.type([9, 0, " more"]);
    await deliver(id, a.delivery(), a.screen);
    await collabRooms.reactionsSettled();
    expect([await bodyOf(id), roomOf(ws, id)!.text]).toEqual(["note mine more", "note mine more"]);
  });

  it.each([
    ["typing", [[0, 0, "my "] as Op], "my keep these words"],
    ["deleting", [[0, 5, ""] as Op], "these words"],
  ])("a record whose start differs from the open room's text, %s: none of the other's words is lost or moved", async (_what, ops, mine) => {
    const id = await newNote("keep these words");
    const record = offline("w1", "keep these words", typed("w1", ops));
    await save(id, "keep these words\n\nbo added", "keep these words", bo);
    await page(bo, id);
    await deliver(id, record, apply("keep these words", ops));
    await collabRooms.reactionsSettled();
    expect(await bodyOf(id)).toBe(`${mine}\n\nbo added`);
    expect(roomOf(ws, id)!.text).toBe(`${mine}\n\nbo added`);
  });

  it("saved past the open room, a batch still on its way arrives afterwards: the room does not take it", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    await page(bo, id);
    a.type([4, 0, " mine"]);
    // (not the room's: saved by the ordinary way)
    const delivery = { ...a.delivery(), room: { epoch: "another", version: 0 } };
    await deliver(id, delivery, a.screen);
    await expect(a.send()).rejects.toThrow("room_closed");
    expect(await handBack(ann, ws, id, a.client, 0, [])).toEqual({ stored: false });
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("a writer a delivery takes over is put out of the open room: what it sends afterwards is not taken", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    const b = await page(ann, id);
    a.type([4, 0, " one"]);
    await a.send();
    await roomOf(ws, id)!.flush();
    // the reloaded page's record: the old writer's edit, then its own on top of it
    const born = a.delivery().record.born;
    const own = typed(b.client, [[8, 0, " two"]], [`${a.client}:1`]);
    const record = { ...a.delivery().record, edits: [...a.delivery().record.edits, ...own], born: { ...born, [b.client]: today() } };
    await deliver(id, { writer: b.client, after: [a.client], record }, "note one two");
    a.type([8, 0, " late"]);
    await expect(a.send(1)).rejects.toThrow("room_closed");
    await roomOf(ws, id)!.flush();
    expect(await bodyOf(id)).toBe("note one two");
  });

  // A record that names writers it took over is judged as any other: the room is never handed it.
  describe("a room's own editor that took over from another writer", () => {
    const later = (a: Awaited<ReturnType<typeof page>>, after: string[]): TypingDelivery => ({ ...a.delivery(), after, record: { ...a.delivery().record, born: { ...a.delivery().record.born, ...Object.fromEntries(after.map((w) => [w, today()])) } } });

    it("the earlier writer not delivered yet: told to wait, and its paragraph is there once afterwards", async () => {
      const id = await newNote("note");
      const b = await page(ann, id);
      b.type([4, 0, "\n\nlate and more"]);
      expect(await refused(deliver(id, later(b, ["wA"]), b.screen))).toBe("typing_out_of_order");
      expect(await bodyOf(id)).toBe("note");
      closeAll();
      await deliver(id, offline("wA", "note", typed("wA", [[4, 0, "\n\nlate"]])), "note\n\nlate");
      // its record does not hold what the note now has of the writer it named: kept on the page for the person, not put in beside it
      expect(await refused(deliver(id, later(b, ["wA"]), b.screen))).toBe("typing_unusable");
      expect(await bodyOf(id)).toBe("note\n\nlate");
    });

    it("the earlier writer's mark came first (none of its edits): it is marked followed, and its late record is not used", async () => {
      const id = await newNote("note");
      await deliver(id, offline("wA", "note", []), "note");
      const b = await page(ann, id);
      b.type([4, 0, "\n\nlate and more"]);
      await deliver(id, later(b, ["wA"]), b.screen);
      closeAll();
      expect(await refused(deliver(id, offline("wA", "note", typed("wA", [[4, 0, "\n\nlate"]])), "note\n\nlate"))).toBe("typing_unusable");
      expect(count(await bodyOf(id), "late")).toBe(1);
    });

    it("the writer it names has ended: refused, and nothing is written", async () => {
      const id = await newNote("note");
      await deliver(id, offline("wA", "note", typed("wA", [[4, 0, " alpha"]])), "note alpha beta");
      const b = await page(ann, id);
      b.type([b.screen.length, 0, " more"]);
      expect(await refused(deliver(id, later(b, ["wA"]), b.screen))).toBe("typing_unusable");
      expect(await bodyOf(id)).toBe("note alpha beta");
    });
  });

  it("edits made on another writer's edit the room does not hold are not handed to the room, and nothing is set aside as a conflict", async () => {
    const id = await newNote("note");
    const b = await page(ann, id);
    const theirs = typed("wA", [[4, 0, " late"]], b.delivery().record.heads);
    const mine = { id: `${b.client}:1`, parents: ["wA:1"], ops: [[0, 0, "my "] as Op] };
    const delivery = b.delivery();
    const record = { ...delivery.record, edits: [...delivery.record.edits, ...theirs, mine], born: { ...delivery.record.born, wA: today() } };
    const first = await refused(deliver(id, { ...delivery, record }, "my note late"));
    const second = await refused(deliver(id, offline("wA", "note", theirs), "note late"));
    const conflicts = (await q(`SELECT 1 FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id = $1`, [id])).rows.length;
    // judged as a whole it is refused (the page keeps it), and the other writer's own delivery is then saved with nothing set aside
    expect({ first, second, body: await bodyOf(id), conflicts }).toEqual({ first: "typing_unusable", second: "saved", body: "note late", conflicts: 0 });
  });

  it("a record without the day one of its writers was made is refused: a forgotten mark is not read as nothing taken", async () => {
    const id = await newNote("note");
    const record = offline("w1", "note", typed("w1", [[4, 0, " mine"]]));
    await deliver(id, record, "note mine");
    expect(await refused(deliver(id, { ...record, record: { ...record.record, born: {} } }, "note mine"))).toBe("typing_unusable");
    const other = offline("w2", "note mine", [...typed("w0", [[9, 0, " x"]]), ...typed("w2", [[11, 0, " y"]], ["w0:1"])]);
    expect(await refused(deliver(id, other, "note mine x y"))).toBe("typing_unusable");
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("a tab that died with a batch on the way, after the new page's writer was saved: the room refuses the old one", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    a.type([4, 0, " one"]);
    // the old record lost its edit; the new page types it as its own, naming the old writer
    const old = a.delivery();
    await deliver(id, { ...old, record: { ...old.record, edits: [] } }, "note");
    await deliver(id, offline("w2", "note", typed("w2", [[4, 0, " one"]]), [a.client]), "note one");
    await expect(a.send()).rejects.toThrow("room_closed");
    await collabRooms.reactionsSettled();
    expect(await bodyOf(id)).toBe("note one");
    // and a later delivery of the old writer, bringing that edit, is refused too
    expect(await refused(deliver(id, old, "note one"))).toBe("typing_unusable");
  });

  it("while a delivery is under way no room opens, and the writer's batches are turned away", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    a.type([4, 0, " mine"]);
    const delivery = { ...a.delivery(), room: { epoch: "another", version: 0 } };
    const sending = deliver(id, delivery, a.screen);
    await expect(a.send()).rejects.toThrow("collab_behind");
    await sending;
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("someone who may no longer edit delivers nothing, and the room is left as it was", async () => {
    const id = await newNote("note");
    const eve = await persistActor(ws, { id: "", name: `eve-${randomUUID()}`, role: "editor", type: "human" });
    const e = await page(eve, id);
    e.type([4, 0, " theirs"]);
    await q(`UPDATE space_members SET permission = 'view' WHERE actor_id = $1`, [eve.id]);
    expect(await refused(deliver(id, e.delivery(), e.screen, eve))).not.toBe("saved");
    expect(await bodyOf(id)).toBe("note");
    expect(roomOf(ws, id)!.memberOf(e.client)).not.toBeNull();
  });

  it("edits that leave the text as it was are still marked, so a later record can follow them", async () => {
    const id = await newNote("note");
    await deliver(id, offline("w1", "note", typed("w1", [[4, 0, "x"], [4, 1, ""]])), "note");
    expect((await readTypingMarks(ws, id)).taken("w1", today())).toBe(2);
  });

  it("PATCH /api/nodes/:id answers what was taken, and names the writers it waits for", async () => {
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", ann); await next(); });
    app.route("/api/nodes", nodesRouter);
    const id = await newNote("note");
    const patch = async (markdown: string, typing: TypingDelivery, extra: Record<string, unknown> = {}) => {
      const res = await app.request(`/api/nodes/${id}`, { method: "PATCH", body: JSON.stringify({ markdown, base_markdown: "note", typing, ...extra }), headers: { "Content-Type": "application/json" } });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const next = offline("w2", "note", typed("w2", [[4, 0, " two"]], ["w1:1"]), ["w1"]);
    expect(await patch("note two", next)).toEqual({ status: 409, body: { error: "typing_out_of_order", waiting: ["w1"] } });
    const saved = await patch("note one", offline("w1", "note", typed("w1", [[4, 0, " one"]])), { title: "Renamed" });
    expect([saved.status, saved.body.markdown, saved.body.title, saved.body.typing_taken]).toEqual([200, "note one", "Renamed", { writer: "w1", n: 1 }]);
    const patched = await patch("x", offline("w3", "note", []), { markdown_patch: {} });
    expect([patched.status, patched.body.error]).toEqual([400, "typing_malformed"]);
  });

  it("malformed typing is refused: a gap in one writer's numbers", async () => {
    const id = await newNote("note");
    const gap = offline("w1", "note", [...typed("w1", [[0, 0, "a"]]), ...typed("w1", [[1, 0, "b"]], ["w1:1"], 3)]);
    expect(await refused(deliver(id, gap, "abnote"))).toBe("typing_malformed");
  });

  // Enter pressed inside somebody else's word that is not stored yet. A line break one typed puts nothing on a line (replay `touchesUncovered`),
  // so it is not refused: what matters is that their word arrives whole when they deliver it.
  it("Enter inside another's unstored word: their word arrives whole afterwards", async () => {
    const id = await newNote("x");
    const theirs = typed("w0", [[1, 0, " unfinished"]]);
    const record = offline("w1", "x", [...theirs, ...typed("w1", [[5, 0, "\n"]], ["w0:1"])]);
    record.record.born.w0 = today();
    await deliver(id, record, apply("x unfinished", [[5, 0, "\n"]]));
    await deliver(id, offline("w0", "x", theirs), "x unfinished", bo);
    const body = await bodyOf(id);
    expect([count(body, "unfinished"), body.includes("\n")]).toEqual([1, true]);
  });

  // Typing a room took and had not marked when it closed (its store changed nothing, or a save from outside held it).
  it("a room closed with typing it never marked: delivering that typing again does not double it", async () => {
    const id = await newNote("note");
    const a = await page(ann, id);
    a.type([4, 0, " mine"]);
    await a.send();
    stopListening();
    try { await save(id, "note mine", "note"); } finally { listen(); }
    closeAll();
    await q(`UPDATE note_versions SET typing_marks = NULL WHERE note_id = $1`, [id]);
    await deliver(id, a.delivery(), a.screen);
    expect(count(await bodyOf(id), "mine")).toBe(1);
  });

  // A restored backup holds versions and no marks.
  it("versions without marks (a restored backup): a record already in the note is not doubled", async () => {
    const id = await newNote("note");
    const record = offline("w1", "note", typed("w1", [[4, 0, " mine"]]));
    await deliver(id, record, "note mine");
    await q(`UPDATE note_versions SET typing_marks = NULL WHERE note_id = $1`, [id]);
    await deliver(id, record, "note mine");
    expect(await bodyOf(id)).toBe("note mine");
  });

  it("a join that is refused leaves the empty room to close as any empty room does", async () => {
    const id = await newNote("note");
    collabRooms.timing.closeGraceMs = 20;
    await expect(join(ann, ws, id, () => {}, { follows: [], admit: null })).rejects.toThrow("collab_engine");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(roomOf(ws, id)).toBeNull();
  });
});
