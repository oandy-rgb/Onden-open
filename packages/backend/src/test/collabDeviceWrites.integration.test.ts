// Who writes a note on a device with its own copy while its page is in a server's room (docs/architecture/proposals/coedit-own-copy-devices-2026-12-24.md).
// No product code does this yet: these tests run the proposed write rule against the real room (node A, the server), the real exchange and the real
// ordinary save (node B, the device), and pin what the merge does with each order of events. The "page" here is a few lines of this file, not the editor.
//
// The rule: while in the room the device writes nothing. After a lost connection (or a closed page) it first learns what the server stored from the room,
// takes it with one exchange, and writes its own text over exactly that. Writing at once instead makes two versions of a paragraph to decide between
// (pinned below; the merge by lines before rule 6 put a corrected word in the note twice and asked nobody).
//
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { ReplicaSnapshot } from "@onden/markdown/replay";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer, settleBoth } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { updateNode } from "../services/nodeUpdate.js";

registerShippedModules();

const open: RealNode[] = [];
const { flush: flushTiming, reconnectGraceMs } = collabRooms.timing;
afterEach(async () => {
  collabRooms.closeAll();
  Object.assign(collabRooms.timing, { flush: flushTiming, reconnectGraceMs });
  for (const n of open.splice(0)) await n.close().catch(() => undefined);
});

const START = "intro\n\nhello";

/** A (the server) holds a world and one note; B (the device) has joined it and holds the same note. The room stores only when told to. */
async function world(): Promise<{ a: Peer; b: Peer; id: string }> {
  // No timer of the room may start a read by itself: nothing would await it, and it could run while another node has the database. The page here opens
  // no stream, so the room would also put it out after the reconnect grace.
  Object.assign(collabRooms.timing, { flush: { idleFlushMs: 600_000, maxFlushMs: 600_000 }, reconnectGraceMs: 600_000 });
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const made = await buildSourceWorld(na);
  const a = peerOf("A", na, made);
  await markWorld(a);
  await fillFrom(nb, made, await capture(na, made, 12_000));
  const b = peerOf("B", nb, made);
  await admit(a, b);
  const id = randomUUID();
  await onNode(a.node, () => a.call("POST", "/api/nodes", { id, title: "Shared note", markdown: START, space_id: a.space }));
  await settleBoth(a, b);
  return { a, b, id };
}

/** What a node holds of the note: the text it shows, the kind of its two-version view (null: one version) and every other version it keeps. */
const holds = (p: Peer, id: string) => onNode(p.node, async () => {
  const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const view = (await q<{ kind: string; markdown: string }>(`SELECT kind, markdown FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0];
  const others = (await q<{ value: unknown }>(`SELECT value FROM sync_stamp_heads`)).rows.map((r) => String(r.value)).sort();
  return { shown: view?.markdown ?? stored, kind: view?.kind ?? null, others };
});

const times = (text: string, word: string) => text.split(word).length - 1;

const save = (p: Peer, id: string, markdown: string, baseMarkdown: string) =>
  onNode(p.node, () => updateNode(p.ws, id, { markdown }, { actor: p.owner, baseMarkdown }));

/** The device's page in the server's room. It types at the end of the note; `synced` is the text it counts as saved. */
async function pageInRoom(a: Peer, b: Peer, id: string) {
  const joined = await onNode(a.node, () => collabRooms.join(a.owner, a.ws, id, () => {}, { admit: null, follows: ["eg-walker"] }));
  expect(joined.engine).toBe("eg-walker");
  // (alone in the room: each edit is made on the one before)
  let made = 0, heads = (joined.history as ReplicaSnapshot).heads;
  let version = joined.version;
  const page = {
    text: joined.doc,
    synced: joined.doc,
    async type(words: string) {
      const edit = { id: `${joined.client_id}:${++made}`, parents: heads, ops: [[page.text.length, 0, words]] };
      heads = [edit.id];
      const answer = await onNode(a.node, () => collabRooms.submit(a.owner, a.ws, id, joined.client_id, version, [{ changes: edit }], undefined));
      version = answer.version;
      page.text += words;
    },
    /** The last one out makes the room store at once: that store is awaited here (flush hands back the run under way). */
    leave: () => onNode(a.node, async () => {
      collabRooms.leave(a.ws, id, joined.client_id);
      await collabRooms.roomOf(a.ws, id)?.flush();
    }),
    /** The room writes what it has into the server's note. */
    store: () => onNode(a.node, async () => { await collabRooms.roomOf(a.ws, id)?.flush(); }),
    /** The device takes what the server has; only then is it counted saved. */
    async take(stored: string) {
      await exchange(a, b);
      expect((await holds(b, id)).shown).toBe(stored);
      page.synced = stored;
    },
  };
  return page;
}

/** The order of a session, and where the connection can be lost in it. Each step is run unless the cut came before it. */
type Step = "typed one" | "stored one" | "took one" | "typed two" | "stored two" | "took two";
const STEPS: Step[] = ["typed one", "stored one", "took one", "typed two", "stored two", "took two"];
type Page = Awaited<ReturnType<typeof pageInRoom>>;
const run: Record<Step, (page: Page) => Promise<unknown>> = {
  "typed one": (page) => page.type(" one"),
  "stored one": (page) => page.store(),
  "took one": (page) => page.take(`${START} one`),
  "typed two": (page) => page.type(" two"),
  "stored two": (page) => page.store(),
  "took two": (page) => page.take(`${START} one two`),
};

describe.skipIf(!isTestDatabase())("a device's page in a server's room: who writes on the device, from which base", { timeout: 60_000 }, () => {
  it("in the room the device writes nothing: what the room stored arrives by exchange, once, with no second version", async () => {
    const { a, b, id } = await world();
    const page = await pageInRoom(a, b, id);
    for (const step of STEPS) await run[step](page);
    await settleBoth(a, b);
    for (const p of [a, b]) expect(await holds(p, id)).toEqual({ shown: `${START} one two`, kind: null, others: [] });
  });

  // The connection is lost after each step; the person goes on typing (adding words, or changing a word already sent). When the server answers again:
  // the room stores what it had received, the device takes it, and only then writes the page's text, over what the server stored.
  const cuts: Array<Step | "joined"> = ["joined", ...STEPS];
  for (const after of cuts) {
    for (const edit of ["adds words", "changes the last word sent"] as const) {
      it(`cut after "${after}", then the person ${edit}: one version on both nodes, every word once`, async () => {
        const { a, b, id } = await world();
        const page = await pageInRoom(a, b, id);
        const at = after === "joined" ? 0 : STEPS.indexOf(after) + 1;
        for (const step of STEPS.slice(0, at)) await run[step](page);
        const text = edit === "adds words" ? `${page.text} off` : page.text.replace(/\S+$/, "changed");
        await page.store();
        await exchange(a, b);
        await save(b, id, text, (await holds(a, id)).shown);
        await settleBoth(a, b);
        for (const p of [a, b]) expect(await holds(p, id)).toEqual({ shown: text, kind: null, others: [] });
      });
    }
  }

  // What the rule is for. The room holds a word the person then corrects offline: written at once, over the last text the page counted saved, the
  // paragraph has two versions and the person is asked. One server with no device keeps the later word and says so (the second test).
  for (const order of ["before", "after"] as const) {
    it(`writing at once, the room storing ${order} that write, over a sent word that was then corrected: both are kept and the person is asked`, async () => {
      const { a, b, id } = await world();
      const page = await pageInRoom(a, b, id);
      await page.type(" oen");
      if (order === "before") await page.store();
      await save(b, id, `${START} one`, page.synced);
      if (order === "after") await page.store();
      await settleBoth(a, b);
      for (const p of [a, b]) {
        const held = await holds(p, id);
        expect(held.kind).toBe("conflict");
        // one paragraph changed on both sides: one reading is shown, never the two words run together, and the other is kept beside it
        expect(held.shown).toBe(order === "before" ? `${START} one` : `${START} oen`);
        expect(held.others).toContain(order === "before" ? `${START} oen` : `${START} one`);
      }
    });
  }

  it("the same on the server alone: a save over the text from before the room's own store wins the paragraph, says so, and the other stays in history", async () => {
    const { a, id } = await world();
    await save(a, id, `${START} oen`, START);
    await save(a, id, `${START} one`, START);
    expect((await holds(a, id)).shown).toBe(`${START} one`);
    const kept = await onNode(a.node, async () => (await q<{ text: string }>(
      `SELECT b.content AS text FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows.map((r) => r.text));
    expect(kept).toContain(`${START} oen`);
    expect((await onNode(a.node, () => q(`SELECT 1 FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id = $1`, [id]))).rowCount).toBe(1);
  });

  // The person leaves the note. The page keeps holding it until the device has taken the room's last text, whichever comes first.
  for (const first of ["an exchange runs before the person leaves", "the person leaves before the exchange runs"] as const) {
    it(`leaving, ${first}: the device writes again only over the text it took, and every word is there once`, async () => {
      const { a, b, id } = await world();
      const page = await pageInRoom(a, b, id);
      await page.type(" one");
      // Nothing is stored yet, so this exchange brings nothing: the page must not count its words as saved.
      if (first === "an exchange runs before the person leaves") {
        await exchange(a, b);
        expect((await holds(b, id)).shown).toBe(START);
      }
      await page.leave();
      await page.take(`${START} one`);
      await save(b, id, `${page.synced} after`, page.synced);
      await settleBoth(a, b);
      for (const p of [a, b]) expect(await holds(p, id)).toMatchObject({ shown: `${START} one after`, kind: null });
    });
  }

  // Nothing on the page's screen came from text the device has not taken (its own sent typing, or another's it received): the server holds nothing that
  // could meet the write later, so it may be made at once. (One page here: the case with another person typing is the same merge as the test below.)
  for (const after of ["joined", "took one", "took two"] as const) {
    it(`cut after "${after}" with nothing sent or received since: writing at once, a changed word included, leaves one version`, async () => {
      const { a, b, id } = await world();
      const page = await pageInRoom(a, b, id);
      for (const step of STEPS.slice(0, after === "joined" ? 0 : STEPS.indexOf(after) + 1)) await run[step](page);
      const text = page.text.replace(/\S+$/, "changed");
      await save(b, id, text, page.synced);
      await settleBoth(a, b);
      for (const p of [a, b]) expect(await holds(p, id)).toEqual({ shown: text, kind: null, others: [] });
    });
  }

  it("different paragraphs, though the server saved twice since the device last took the note: merged, every change in it", async () => {
    const { a, b, id } = await world();
    await save(a, id, "one\n\ntwo\n\nthree", START);
    await settleBoth(a, b);
    await save(a, id, "ONE\n\ntwo\n\nthree", "one\n\ntwo\n\nthree");
    await save(a, id, "ONE\n\nTWO\n\nthree", "ONE\n\ntwo\n\nthree");
    await save(b, id, "one\n\ntwo\n\nTHREE", "one\n\ntwo\n\nthree");
    await settleBoth(a, b);
    // the common version is traced through the server's two saves, and each paragraph has one side's change
    expect(await holds(a, id)).toMatchObject({ shown: "ONE\n\nTWO\n\nTHREE", kind: "merged" });
  });

  it("a device that did not take two of the room's saves before the cut: both versions are kept, the newer is shown, and the person is asked", async () => {
    const { a, b, id } = await world();
    const page = await pageInRoom(a, b, id);
    await page.type(" one");
    await page.store();
    await page.type(" two");
    await page.store();
    await save(b, id, `${page.text} off`, page.synced);
    await settleBoth(a, b);
    const onA = await holds(a, id);
    expect(await holds(b, id)).toEqual(onA);
    expect(onA).toEqual({ shown: `${START} one two off`, kind: "conflict", others: [`${START} one two`] });
  });

  it("written over the room's text before it arrived: the common version is traced, and the other person's paragraph stays in the note", async () => {
    const { a, b, id } = await world();
    const roomText = `${START}\n\nfrom the room`;
    await save(a, id, roomText, START);
    await save(b, id, `${roomText}\n\nmine`, roomText);
    await settleBoth(a, b);
    // before rule 6 the base it named was one this node did not hold, so the newer text alone was shown and the other person's paragraph left the note
    const onA = await holds(a, id);
    expect(await holds(b, id)).toEqual(onA);
    // the two paragraphs stand at one place, in the order of the devices' ids (docs/decisions/body-insert-order.md), which are new each run
    expect(onA.kind).toBe("merged");
    expect([`${START}\n\nmine\n\nfrom the room`, `${START}\n\nfrom the room\n\nmine`]).toContain(onA.shown);
  });

  it("the same order with the device's own held text as the base keeps every paragraph once", async () => {
    const { a, b, id } = await world();
    const roomText = `${START}\n\nfrom the room`;
    await save(a, id, roomText, START);
    await save(b, id, `${roomText}\n\nmine`, START);
    await settleBoth(a, b);
    for (const p of [a, b]) {
      const at = await holds(p, id);
      expect(at.kind).toBe("merged");
      expect([times(at.shown, "from the room"), times(at.shown, "mine")]).toEqual([1, 1]);
    }
  });

  it("the note went to the server's trash while the device was cut off: the device takes that first, its write is refused and the page keeps its words", async () => {
    const { a, b, id } = await world();
    const page = await pageInRoom(a, b, id);
    await page.type(" one");
    await page.store();
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${id}`));
    await exchange(a, b);
    await expect(save(b, id, `${page.text} off`, `${START} one`)).rejects.toMatchObject({ status: 404 });
    const row = await onNode(b.node, async () => (await q<{ markdown: string; trashed: boolean }>(
      `SELECT markdown, deleted_at IS NOT NULL AS trashed FROM content_nodes WHERE id = $1`, [id])).rows[0]!);
    expect(row).toEqual({ markdown: `${START} one`, trashed: true });
  });
});
