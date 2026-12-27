// A save ends only the versions whose words were in front of the writer (migration 325; stampedMerge/README 「一次存檔結束哪些版本」). Real routes on
// real databases (helpers/distSim/realNode.ts: PGlite, or new databases on a `_test` server). Histories A and B are those of PR #3249.
// Red before 325: every save over a note with two versions ended both, so the version the screen did not show was in no node's text and no list named it.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { wordsIn, writeBody } from "./helpers/bodySaveModel.js";
import { readUnit, shownHeadsOf } from "../spine/stampedMerge/index.js";
import type { Unit } from "../spine/stampedMerge/unit.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { admit, exchange, settleOver, threePeers, type Peer, everyPair } from "./helpers/stampedBundleWorld.js";
import { shownBodiesOf } from "../services/shownBody.js";
import { updateNode } from "../services/nodeUpdate.js";
import { NO_INVERSE_PATCH, rebuildPreEventBody } from "../services/eventLog/index.js";
import { updateTask } from "../modules/tasks/update.js";
import { previewEventRestore, restoreEvent } from "../services/eventRestore/restore.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

/** `lost`: what two heads share cannot be traced through the edit log (a version or its record missing, services/bodyLineage.ts), on every node: the
 *  one way two versions that changed different paragraphs still stand unmerged, asking for a decision. */
const trace = vi.hoisted(() => ({ lost: false }));
vi.mock("../services/bodyLineage.js", async (original) => {
  const real = await original<typeof import("../services/bodyLineage.js")>();
  return { ...real, mergeByHistory: async (...args: Parameters<typeof real.mergeByHistory>) => (trace.lost ? { reason: "chain_broken" as const } : real.mergeByHistory(...args)) };
});

registerShippedModules();

const open: RealNode[] = [];
// reset before, not after: the ending every test gets (helpers/stampedEnding.ts) has to run as the test did
beforeEach(() => { trace.lost = false; });
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n";
type Para = "First" | "Second" | "Third" | "Fourth";

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const loaded = async (p: Peer, id: string) => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
/** A person's save from the editor: `change` of the text `p` shows now, made from it. */
async function save(p: Peer, id: string, change: (shown: string) => string): Promise<void> {
  const shown = await loaded(p, id);
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: change(shown), base_markdown: shown }));
}
/** `word` before the paragraph's line, or on a line of its own once an earlier step took that paragraph's words. */
const prefix = (para: Para, word: string) => (t: string) => t.includes(`${para} paragraph.`)
  ? t.replace(new RegExp(`[^\\n]*${para} paragraph\\.`), (line) => `${word} ${line}`) : `${t}\n${word}\n`;
const listed = (p: Peer) => on(p, () => p.call("GET", "/api/sync/conflicts")).then((r: { notes: { note_id: string }[] }) => r.notes.map((n) => n.note_id));
const keep = (p: Peer, id: string) => on(p, () => p.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {})) as Promise<{ kept: number }>;
/** The texts of the versions the note still holds on `p` (the body unit's heads with different words), sorted. */
const versions = (p: Peer, id: string) => on(p, async () => {
  const unit = await readUnit(p.ws, { table: "content_nodes", row: id, field: "body" });
  return [...new Set(shownHeadsOf(unit!).map((h) => h.value as string))].sort();
});

type Three = [Peer, Peer, Peer];
const three = async (): Promise<Three> => (await threePeers(open)) as unknown as Three;

async function world(): Promise<{ peers: Three; id: string }> {
  const peers = await three();
  const [a, b, c] = peers;
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  await exchange(a, c);
  return { peers, id };
}
const settle = (peers: [Peer, Peer, Peer]) => settleOver(everyPair(peers));
/** Every node shows one text, holds the same versions, and lists the note (or not) alike. */
async function agreed(peers: [Peer, Peer, Peer], id: string): Promise<{ text: string; versions: string[]; listed: boolean }> {
  const [a, ...rest] = peers;
  const one = { text: await loaded(a, id), versions: await versions(a, id), listed: (await listed(a)).includes(id) };
  for (const p of rest) expect({ text: await loaded(p, id), versions: await versions(p, id), listed: (await listed(p)).includes(id) }, p.name).toEqual(one);
  return one;
}
/** The heads of the note's body beside the stored one, copies of one text counted each. */
const heads = (p: Peer, id: string) => on(p, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id])).rows[0]!.n));
/** The body unit as stored: every head, the winner first. */
const unitOf = (p: Peer, id: string) => on(p, async () => (await readUnit(p.ws, { table: "content_nodes", row: id, field: "body" }))!);
const named = (unit: Unit) => unit.map((c) => ({ origin: c.stamp.origin, seq: c.stamp.seq, saw: c.saw, value: c.value })).sort((a, b) => (`${a.origin}:${a.seq}` < `${b.origin}:${b.seq}` ? -1 : 1));
/** `save`, and the heads it left are the ones the model's copy of the rule (writeBody) leaves: the same names, the same `saw`, the same texts. */
async function saveAsModelled(p: Peer, id: string, change: (shown: string) => string, where: string): Promise<void> {
  const before = await unitOf(p, id);
  const view = await on(p, async () => (await q<{ kind: "merged" | "conflict" | "needs-decision"; markdown: string }>(`SELECT kind, markdown FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]);
  const text = change(await loaded(p, id));
  await save(p, id, change);
  const after = await unitOf(p, id);
  const own = await on(p, async () => (await q<{ origin: string; seq: string }>(
    `SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id])).rows[0]!);
  // the save wrote nothing (the text it sent was already there)
  if (before.some((c) => c.stamp.origin === own.origin && c.stamp.seq === Number(own.seq))) return;
  const write = after.find((c) => c.stamp.origin === own.origin && c.stamp.seq === Number(own.seq))!;
  let seq = write.stamp.seq;
  const shown = view?.kind === "conflict" ? { kind: "conflict" as const, text: view.markdown, offered: [] } : { kind: view?.kind === "merged" ? "merged" as const : "single" as const, text: before[0]!.value as string };
  expect(named(writeBody(before, write.stamp, text, write.meta ?? null, shown, () => ++seq)), where).toEqual(named(after));
}
const holds = (state: { versions: string[] }, word: string) => state.versions.some((v) => v.includes(word));
/** The number of the newest edit event of the note on `p`. */
const lastEdit = (p: Peer, id: string) => on(p, async () => (await q<{ id: string }>(
  `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id);
/** Undo `eventId` on `p`: the event the undo wrote, or null when there was nothing it could do. */
const undoIfAny = (p: Peer, eventId: string) => on(p, async () => {
  const result = await restoreEvent(eventId, { actor: p.owner, workspaceId: p.ws, cascade: false });
  return "restored" in result ? result.restore_event_id : null;
});
async function undo(p: Peer, eventId: string): Promise<string> {
  const written = await undoIfAny(p, eventId);
  expect(written).not.toBeNull();
  return written!;
}
const viewKind = (p: Peer, id: string) => on(p, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "single");

describe.skipIf(!isTestDatabase())("a save ends only the versions whose words the writer had in front of them", () => {
  it("history B: two writes of one side, then a save over the view that asks for a decision: the other side's words stay, and the note keeps asking", async () => {
    trace.lost = true;
    const { peers, id } = await world();
    const [a, , c] = peers;
    await save(a, id, prefix("Fourth", "Aw"));
    await save(c, id, prefix("Second", "Cw1"));
    await save(c, id, prefix("First", "Cw2"));
    await exchange(a, c);
    expect(await loaded(c, id), "the screen shows C's own version").not.toContain("Aw");
    await save(c, id, prefix("Third", "Cw3"));
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.text).toContain("Cw3");
    expect(holds(state, "Aw"), "A's version is still held").toBe(true);
    expect(state.listed, "and the note still asks").toBe(true);
    // deciding ends it, on every node
    expect((await keep(c, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    const after = await agreed(peers, id);
    expect(after.listed).toBe(false);
    expect(after.versions).toEqual([state.text]);
  }, 600_000);

  it("history A with a word both replaced: a save of another paragraph leaves the other side's words held", async () => {
    const { peers, id } = await world();
    const [, b, c] = peers;
    await save(c, id, (t) => t.replace("Third paragraph.", "Cwthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(c, b);
    expect(await loaded(b, id)).not.toContain("Cwthird");
    await save(b, id, prefix("First", "Bx"));
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.text).toContain("Bx");
    expect(holds(state, "Cwthird")).toBe(true);
    expect(state.listed).toBe(true);
  }, 600_000);

  it("history A as written: one paragraph changed by both, so one side is shown, the other kept, and the note asks", async () => {
    const { peers, id } = await world();
    const [, b, c] = peers;
    await save(c, id, prefix("Third", "Cw"));
    await save(b, id, prefix("Third", "Bw"));
    await exchange(c, b);
    await save(b, id, prefix("First", "Bx"));
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.text).toContain("Bw");
    expect(state.text).toContain("Bx");
    expect(state.text).not.toContain("Cw");
    expect(holds(state, "Cw")).toBe(true);
    expect(state.listed).toBe(true);
  }, 600_000);

  it("two writes of each side in different paragraphs: merged by paragraphs, every word in the one text and nothing to decide", async () => {
    const { peers, id } = await world();
    const [a, , c] = peers;
    await save(a, id, prefix("Fourth", "Aw"));
    await save(c, id, prefix("Second", "Cw1"));
    await save(c, id, prefix("First", "Cw2"));
    await exchange(a, c);
    await save(c, id, prefix("Third", "Cw3"));
    await settle(peers);
    const state = await agreed(peers, id);
    for (const word of ["Aw", "Cw1", "Cw2", "Cw3"]) expect(state.text, word).toContain(word);
    expect(state.listed).toBe(false);
  }, 600_000);

  it("the writer's own version is the one not shown: it stays through several saves, and the versions do not pile up", async () => {
    trace.lost = true;
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, prefix("Fourth", "Aw"));
    await save(b, id, prefix("Second", "Bw1"));
    await save(b, id, prefix("First", "Bw2"));
    await exchange(b, a);
    expect(await loaded(a, id), "A is shown B's newer version, not its own").not.toContain("Aw");
    for (const word of ["Ax1", "Ax2", "Ax3"]) {
      await save(a, id, prefix("Third", word));
      expect((await versions(a, id)).length, word).toBe(2);
      expect(holds({ versions: await versions(a, id) }, "Aw"), word).toBe(true);
      expect(await listed(a)).toContain(id);
    }
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.text).toContain("Ax3");
    expect(state.versions).toHaveLength(2);
    expect(holds(state, "Aw")).toBe(true);
    // B, which only heard of it, saves too: A's own words are still held
    for (const word of ["By1", "By2"]) await save(b, id, prefix("Second", word));
    await settle(peers);
    const later = await agreed(peers, id);
    expect(later.versions).toHaveLength(2);
    expect(holds(later, "Aw")).toBe(true);
    expect(later.text).toContain("By2");
    expect((await keep(b, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    expect(await agreed(peers, id)).toEqual({ text: later.text, versions: [later.text], listed: false });
  }, 600_000);

  it("both sides save over the view, hearing each other between saves: the versions stay at two", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await settle(peers);
    for (let round = 0; round < 3; round++) {
      await save(a, id, prefix("First", `Ax${round}`));
      await settle(peers);
      await save(b, id, prefix("Second", `Bx${round}`));
      await settle(peers);
      expect((await agreed(peers, id)).versions, `round ${round}`).toHaveLength(2);
    }
    const state = await agreed(peers, id);
    for (const word of ["Awthird", "Bwthird", "Ax2", "Bx2"]) expect(holds(state, word), word).toBe(true);
    expect(state.listed).toBe(true);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    expect(await agreed(peers, id)).toEqual({ text: state.text, versions: [state.text], listed: false });
  }, 600_000);

  // KNOWN: two saves neither side heard of, while a version waits, do not merge (heads of two bases are never merged: stampedMerge/body.ts), so the one the
  // screen does not show stays as one more version per such round. One decision ends them all.
  it("both sides save over the view before they hear each other: nothing is lost, and one decision ends it everywhere", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await settle(peers);
    const ROUNDS = 3;
    for (let round = 0; round < ROUNDS; round++) {
      await save(a, id, prefix("First", `Ax${round}`));
      await save(b, id, prefix("Second", `Bx${round}`));
      await settle(peers);
    }
    const state = await agreed(peers, id);
    for (const word of ["Awthird", "Bwthird", "Ax0", "Bx0", "Ax2", "Bx2"]) expect(holds(state, word), word).toBe(true);
    expect(state.listed).toBe(true);
    expect(state.versions.length).toBeLessThanOrEqual(2 + ROUNDS);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    expect(await agreed(peers, id)).toEqual({ text: state.text, versions: [state.text], listed: false });
  }, 600_000);

  // Two nodes writing in turn, the later writer changing each round, with no decision. A save that writes a kept version again (its `saw` would reach it) does
  // so on each node, under each node's own name: copies with one text must come together again, or they double until a page of the note is refused.
  it("fourteen rounds with the later writer changing: the heads grow by the new texts, not by copies of them", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await settle(peers);
    const ROUNDS = 14;
    for (let round = 0; round < ROUNDS; round++) {
      const [first, second] = round % 2 ? [b, a] : [a, b];
      await saveAsModelled(first, id, prefix("First", `x${round}${first.name}`), `round ${round}`);
      await saveAsModelled(second, id, prefix("First", `y${round}${second.name}`), `round ${round}`);
      await settle(peers);
      const count = await heads(a, id);
      // one text more a round at most, and no text held more than once by each node that wrote it again
      expect(count, `round ${round}`).toBeLessThanOrEqual(2 * (round + 3));
      expect((await versions(a, id)).length, `round ${round}`).toBeLessThanOrEqual(round + 3);
    }
    const state = await agreed(peers, id);
    for (const word of ["Awthird", "Bwthird"]) expect(holds(state, word), word).toBe(true);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    expect(await heads(b, id)).toBe(0);
    expect(await agreed(peers, id)).toEqual({ text: state.text, versions: [state.text], listed: false });
  }, 900_000);

  it("a save whose text holds the other version's lines ends it", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(a, b);
    const other = (await versions(b, id)).find((v) => v.includes("Awthird"))!;
    const shown = await loaded(b, id);
    await save(b, id, () => `${shown}\n${other}`);
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.listed).toBe(false);
    expect(state.text).toContain("Awthird");
    expect(state.versions).toEqual([state.text]);
  }, 600_000);

  it("a save sent later from an old text (an offline queue) keeps the version it never showed", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    const old = await loaded(b, id); // what B's editor held when it went offline
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await exchange(a, b);
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: prefix("First", "Bq")(old), base_markdown: old }));
    await settle(peers);
    const state = await agreed(peers, id);
    for (const word of ["Awthird", "Bwthird", "Bq"]) expect(holds(state, word), word).toBe(true);
  }, 600_000);

  it("a save through the API with no base text keeps the version it never showed", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(a, b);
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: "Rewritten.\n" }));
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.text).toBe("Rewritten.\n");
    expect(holds(state, "Awthird") || holds(state, "Bwthird"), "the version that was not shown").toBe(true);
    expect(state.listed).toBe(true);
  }, 600_000);

  it("a save over a cleanly merged view ends every version, as before", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, prefix("First", "Aw"));
    await save(b, id, prefix("Third", "Bw"));
    await exchange(a, b);
    await save(b, id, prefix("Fourth", "Bx"));
    await settle(peers);
    const state = await agreed(peers, id);
    expect(state.versions).toEqual([state.text]);
    for (const word of ["Aw", "Bw", "Bx"]) expect(state.text).toContain(word);
  }, 600_000);

  it("a write sent again after the decision does not bring the version back", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(a, b);
    await save(b, id, prefix("First", "Bx1"));
    await save(b, id, prefix("First", "Bx2"));
    await settle(peers);
    expect((await keep(b, id)).kept).toBeGreaterThan(0);
    await settle(peers);
    const { resendAll } = await import("./helpers/stampedBundleWorld.js");
    for (const [from, to] of everyPair(peers)) await resendAll(from, to);
    expect((await agreed(peers, id)).listed).toBe(false);
    const clock = await on(a, async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [a.ws, id])).rows[0]!.n);
    expect(clock).toBe("0");
  }, 600_000);

  it("a node that joined by snapshot holds the kept version, and its save keeps it too", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(a, b);
    await save(b, id, prefix("First", "Bx1"));
    await save(b, id, prefix("First", "Bx2"));
    const node = await openNode("d");
    open.push(node);
    await fillFrom(node, b, await capture(b.node, b));
    const d: Peer = { ...b, name: "D", node };
    await admit(b, d);
    await admit(d, b);
    expect(await versions(d, id)).toEqual(await versions(b, id));
    expect(await listed(d)).toContain(id);
    await save(d, id, prefix("Second", "Dw"));
    await exchange(d, b);
    for (const word of ["Awthird", "Bwthird", "Dw"]) expect((await versions(b, id)).some((v) => v.includes(word)), word).toBe(true);
    expect(await versions(b, id)).toEqual(await versions(d, id));
  }, 600_000);

  // A node without migration 325: the two functions it redefines, as the migrations before it left them. The stamps are of one shape, so the two exchange.
  it("old and new code exchanging: every node ends with the same versions; an old node's save still ends all it holds", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    const functionOf = (file: string, name: string) => {
      const sql = readFileSync(new URL(`../../db/migrations/${file}`, import.meta.url), "utf8");
      const from = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
      return sql.slice(from, sql.indexOf("$$ LANGUAGE plpgsql;", from) + "$$ LANGUAGE plpgsql;".length);
    };
    await on(c, async () => {
      await q(functionOf("306_touched_loser_is_no_conflict.sql", "sync_stamp_put_over"));
      await q(functionOf("250_body_write_carries_its_base.sql", "sync_stamp_put_row"));
    });
    await save(a, id, (t) => t.replace("Third paragraph.", "Awthird paragraph."));
    await save(b, id, (t) => t.replace("Third paragraph.", "Bwthird paragraph."));
    await exchange(a, b);
    await save(b, id, prefix("First", "Bx1"));
    await save(b, id, prefix("First", "Bx2"));
    await settle(peers);
    const kept = await agreed(peers, id);
    for (const word of ["Awthird", "Bwthird", "Bx2"]) expect(holds(kept, word), word).toBe(true);
    // the old node saves over the same state: as before 325, it replaces every version, and the new nodes take that
    await save(c, id, prefix("Second", "Cold"));
    await settleOver([...everyPair(peers)].reverse());
    const after = await agreed(peers, id);
    expect(after.versions).toEqual([after.text]);
    expect(after.listed).toBe(false);
    expect(after.text).toContain("Cold");
  }, 600_000);

  /** A version waiting on A and B: A is shown B's. */
  async function waitingOnA(extra = ""): Promise<{ peers: Three; id: string }> {
    const { peers, id } = await world();
    const [a, b] = peers;
    if (extra) {
      await save(a, id, (t) => `${t}${extra}`);
      await exchange(a, b);
    }
    await save(a, id, prefix("Second", "Aw"));
    await save(b, id, prefix("Second", "Bw1"));
    await save(b, id, prefix("Second", "Bw2"));
    await exchange(b, a);
    expect(await loaded(a, id)).not.toContain("Aw");
    return { peers, id };
  }
  /** One transaction on `p` that saves the note's body once for each of `changes`, each from the text then shown. */
  const savesInOne = (p: Peer, id: string, changes: ((shown: string) => string)[]) => on(p, () => withEventTransaction(p.ws, async () => {
    for (const change of changes) {
      const shown = (await shownBodiesOf(p.ws, [id])).get(id) ?? (await q<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).rows[0]!.m;
      await updateNode(p.ws, id, { markdown: change(shown) }, { actor: p.owner, baseMarkdown: shown });
    }
  }));
  /** No write's `saw` names itself or a later write of its own node: a receiver refuses such a package whole. */
  const selfSeen = (p: Peer) => on(p, async () => Number((await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM (SELECT origin, seq, saw FROM sync_stamps UNION ALL SELECT origin, seq, saw FROM sync_stamp_heads) x
      WHERE origin <> 'genesis' AND COALESCE((saw ->> origin)::bigint, -1) >= seq`)).rows[0]!.n));

  it("one transaction that saves the note twice, the second holding the version the first kept: no write has seen itself, and the peers take it", async () => {
    const { peers, id } = await waitingOnA();
    const [a, b] = peers;
    const other = (await versions(a, id)).find((v) => v.includes("Aw"))!;
    // after this the winner is A's own, numbered above the version that waits: the next save writes that version again
    await save(a, id, prefix("First", "Ax0"));
    await savesInOne(a, id, [prefix("First", "Ax"), (t) => `${t}\n${other}`]);
    expect(await selfSeen(a)).toBe(0);
    await settle(peers);
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Unrelated", markdown: "x", space_id: a.space })) as { id?: string; node?: { id: string } };
    await exchange(a, b);
    expect(await loaded(b, made.id ?? made.node!.id)).toBe("x");
    expect((await agreed(peers, id)).listed).toBe(false);
  }, 600_000);

  it("ticking a repeating task in a save that also puts the kept paragraph back: the peers take it", async () => {
    const { peers, id } = await waitingOnA("\n- [ ] run {task}\n");
    const [a, b] = peers;
    const task = await on(a, async () => (await q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL AND task_id IS NOT NULL`, [id])).rows[0]!.t);
    await on(a, () => updateTask(a.owner, task, { when_date: "2026-12-24", recur: "1d" }));
    await save(a, id, prefix("First", "Ax"));
    const other = (await versions(a, id)).find((v) => v.includes("Aw"))!;
    // ticked, with the other version's paragraphs put back above the line: the first write does not hold that version (its box is open there) and writes it
    // again; the next occurrence opens the box in a second write of the same save, which holds it
    await save(a, id, (t) => `${other.replace(/^- \[.\].*$/gm, "").trim()}\n\n${t.replace("- [ ] run", "- [x] run")}`);
    expect(await selfSeen(a)).toBe(0);
    await settle(peers);
    await exchange(a, b);
    await agreed(peers, id);
  }, 600_000);

  it("random transactions of one to three saves of a note with a waiting version: no write has seen itself, every word is held", async () => {
    const SEED = seedFrom("SAVE_KEEPS_TX_SEED");
    const { peers, id } = await waitingOnA();
    const rng = makeRng(SEED);
    await save(peers[0], id, prefix("First", "Ax0"));
    const typed = ["Aw", "Bw1", "Bw2", "Ax0"];
    for (let i = 0; i < 8; i++) {
      const p = rng.pick(peers);
      const changes = Array.from({ length: 1 + rng.int(3) }, (_, k) => {
        const word = `t${i}k${k}z`;
        typed.push(word);
        const kept = rng.chance(0.3);
        return kept ? (t: string) => `${prefix("First", word)(t)}\nAw Second paragraph.` : prefix(rng.pick(["First", "Third"] as const), word);
      });
      await savesInOne(p, id, changes);
      expect(await selfSeen(p), `SAVE_KEEPS_TX_SEED=${SEED} step ${i}`).toBe(0);
      if (rng.chance(0.5)) await exchange(p, rng.pick(peers.filter((x) => x !== p)));
    }
    await settle(peers);
    const state = await agreed(peers, id);
    for (const word of typed) expect(holds(state, word), `${word} SAVE_KEEPS_TX_SEED=${SEED}`).toBe(true);
  }, 900_000);

  it("an undo that leaves a version standing shows what every other node shows", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    const undo = (p: Peer) => on(p, async () => {
      const last = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id;
      expect(await restoreEvent(last, { actor: p.owner, workspaceId: p.ws, cascade: false })).toMatchObject({ restored: true });
    });
    await save(a, id, prefix("Third", "Aw"));
    await save(b, id, prefix("First", "Bw"));
    await undo(b);
    await exchange(a, b);
    await undo(b);
    await settle(peers);
    await agreed(peers, id);
  }, 600_000);

  it("a save that leaves a version standing has the links of the text it shows, as every other node has", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await on(a, () => a.call("POST", "/api/nodes", { title: "Target", markdown: "t", space_id: a.space }));
    await exchange(a, b);
    await exchange(a, peers[2]);
    await save(a, id, (t) => t.replace("Third paragraph.", "Third paragraph. [[Target]]"));
    await save(b, id, prefix("First", "Bw"));
    await save(b, id, (t) => t.replace("Bw First", "First"));
    await exchange(a, b);
    await save(b, id, prefix("First", "Bx"));
    await settle(peers);
    await settle(peers);
    await agreed(peers, id);
    const links = (p: Peer) => on(p, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_edges WHERE source_node_id = $1`, [id])).rows[0]!.n));
    expect([await links(a), await links(b), await links(peers[2])]).toEqual([1, 1, 1]);
  }, 600_000);

  // An undo starts from the text the note shows, as a save does. Red before that: it was worked out from the stored body (the winning head) alone, and over a
  // merged view, which ends every head, the other devices' words went from the note on every node with nothing listing them.
  describe.each([["two", false], ["three", true]] as const)("undo and restore with another device's words in the note (%s nodes)", (_n, third) => {
    /** A (and C) write apart from B, then B: B's is the newer head, so the stored body is B's and lacks the others' words. */
    async function apart(bs: ((t: string) => string)[], a: (t: string) => string, c: (t: string) => string = prefix("Second", "Cw")): Promise<{ peers: Three; id: string; events: string[] }> {
      const { peers, id } = await world();
      const [pa, pb, pc] = peers;
      await save(pa, id, a);
      if (third) await save(pc, id, c);
      const events: string[] = [];
      for (const change of bs) { await save(pb, id, change); events.push(await lastEdit(pb, id)); }
      await exchange(pa, pb);
      if (third) await exchange(pc, pb);
      return { peers, id, events };
    }
    const others = third ? ["Aw", "Cw"] : ["Aw"];

    it("merged: undo takes back only its own words, and cancelling the undo puts them back", async () => {
      const { peers, id, events } = await apart([prefix("First", "Bw")], prefix("Third", "Aw"));
      const [, b] = peers;
      expect(await viewKind(b, id)).toBe("merged");
      const preview = await on(b, () => previewEventRestore(events[0]!, { actor: b.owner, workspaceId: b.ws }));
      const shownInPreview = preview as { preview: { current_body: string; restored_body: string } };
      for (const word of others) expect(shownInPreview.preview.restored_body, word).toContain(word);
      expect(shownInPreview.preview.current_body).toBe(await loaded(b, id));
      const undone = await undo(b, events[0]!);
      expect(await loaded(b, id)).not.toContain("Bw");
      for (const word of others) expect(await loaded(b, id), word).toContain(word);
      await settle(peers);
      const state = await agreed(peers, id);
      expect(state.text).not.toContain("Bw");
      for (const word of others) expect(state.text, word).toContain(word);
      await undo(b, undone);
      await settle(peers);
      const back = await agreed(peers, id);
      for (const word of ["Bw", ...others]) expect(back.text, word).toContain(word);
    }, 600_000);

    it("merged: cancelling an undo keeps the words that arrived after the undo", async () => {
      const { peers, id } = await world();
      const [a, b, c] = peers;
      await save(b, id, prefix("First", "Bw"));
      const saved = await lastEdit(b, id);
      await exchange(b, a);
      await exchange(b, c);
      await save(a, id, prefix("Third", "Aw"));
      if (third) await save(c, id, prefix("Second", "Cw"));
      const undone = await undo(b, saved);
      await exchange(a, b);
      if (third) await exchange(c, b);
      await undo(b, undone);
      await settle(peers);
      const state = await agreed(peers, id);
      for (const word of ["Bw", ...others]) expect(state.text, word).toContain(word);
    }, 600_000);

    it("conflict: undo and its cancel keep the other side's version, and its paragraphs that merged", async () => {
      const { peers, id, events } = await apart(
        [(t) => prefix("First", "Bx")(t).replace("Third paragraph.", "Bwthird paragraph.")],
        (t) => t.replace("Third paragraph.", "Awthird paragraph.").replace("Fourth paragraph.", "Aw Fourth paragraph."));
      const [, b] = peers;
      expect(await viewKind(b, id)).toBe("conflict");
      expect(await loaded(b, id)).toContain("Aw Fourth");
      const check = async (where: string) => {
        await settle(peers);
        const state = await agreed(peers, id);
        expect(state.text, where).toContain("Aw Fourth");
        expect(holds(state, "Awthird"), where).toBe(true);
        expect(state.listed, where).toBe(true);
        return state;
      };
      const undone = await undo(b, events[0]!);
      expect((await check("after the undo")).text).not.toContain("Bx");
      await undo(b, undone);
      const back = await check("after the cancel");
      expect(back.text).toContain("Bx");
      expect(holds(back, "Bwthird")).toBe(true);
    }, 600_000);

    it("needs a decision: undo and its cancel leave both versions", async () => {
      trace.lost = true;
      const { peers, id } = await world();
      const [a, b, c] = peers;
      await save(a, id, prefix("Fourth", "Aw"));
      await save(b, id, prefix("Second", "Bw1"));
      await save(b, id, prefix("First", "Bw2"));
      const last = await lastEdit(b, id);
      await exchange(a, b);
      if (third) { await save(c, id, prefix("Third", "Cw")); await exchange(c, b); }
      expect(await viewKind(b, id)).toBe("needs-decision");
      const undone = await undoIfAny(b, last);
      await settle(peers);
      const state = await agreed(peers, id);
      expect(holds(state, "Aw")).toBe(true);
      expect(state.listed).toBe(true);
      if (undone) {
        await undo(b, undone);
        await settle(peers);
        const back = await agreed(peers, id);
        expect(holds(back, "Aw")).toBe(true);
        expect(holds(back, "Bw2")).toBe(true);
      }
    }, 600_000);

    // Restoring an old version is a replacement of the whole text the person is looking at: over a merged view it replaces the others' paragraphs as it does on
    // one device, and their own versions stay in history. A version that was not on the screen stays beside it.
    it.each([["merged"], ["conflict"], ["needs-decision"]] as const)("%s: restoring an old version drops no words silently", async (kind) => {
      trace.lost = kind === "needs-decision";
      const { peers, id } = await world();
      const [a, b, c] = peers;
      const change = (para: Para, word: string) => kind === "conflict" ? (t: string) => t.replace(`${para} paragraph.`, `${word} paragraph.`) : prefix(para, word);
      await save(a, id, change("Third", "Aw"));
      if (third) await save(c, id, prefix("Second", "Cw"));
      await save(b, id, change(kind === "conflict" ? "Third" : "First", "Bw1"));
      if (kind === "needs-decision") await save(b, id, prefix("Fourth", "Bw2"));
      await exchange(a, b);
      if (third) await exchange(c, b);
      expect(await viewKind(b, id)).toBe(kind);
      const list = await on(b, () => b.call("GET", `/api/nodes/${id}/versions`)) as { id: string }[];
      await on(b, () => b.call("POST", `/api/nodes/${id}/versions/${list.at(-1)!.id}/restore`, {}));
      await settle(peers);
      const state = await agreed(peers, id);
      expect(state.text).toBe(BASE);
      if (kind === "merged") {
        const kept = await on(b, async () => (await q<{ text: string }>(
          `SELECT b.content AS text FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows.map((r) => r.text));
        for (const word of others) expect(kept.some((t) => t.includes(word)), word).toBe(true);
      } else {
        expect(holds(state, "Aw")).toBe(true);
        expect(state.listed).toBe(true);
      }
    }, 600_000);

    it("merged: undo keeps the task another device added, and its paragraph", async () => {
      const { peers, id, events } = await apart([prefix("First", "Bw")], (t) => `${t}\n- [ ] Aw run {task}\n`);
      const [, b] = peers;
      await undo(b, events[0]!);
      await settle(peers);
      expect((await agreed(peers, id)).text).toContain("Aw run");
      const tasks = await on(b, async () => (await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM block_nodes k JOIN content_nodes t ON t.id = k.task_id WHERE k.note_id = $1 AND k.hidden_at IS NULL AND t.deleted_at IS NULL`, [id])).rows[0]!.n);
      expect(tasks).toBe("1");
    }, 600_000);

    // An undo of a rename sends no body: the stored body stays, the merged view stays, so the paragraph places stay where they are and the version it records
    // is the stored text's.
    it("merged: undoing a rename keeps the other device's paragraphs and task, and records the stored text", async () => {
      const { peers, id } = await world();
      const [a, b, c] = peers;
      await save(a, id, (t) => `${t}\n- [ ] Aw run {task}\n`);
      if (third) await save(c, id, prefix("Second", "Cw"));
      await save(b, id, prefix("First", "Bw"));
      await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { title: "Plan renamed" }));
      const renamed = await lastEdit(b, id);
      await exchange(a, b);
      if (third) await exchange(c, b);
      expect(await viewKind(b, id)).toBe("merged");
      const rows = (p: Peer) => on(p, async () => (await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL`, [id])).rows[0]!.n);
      const liveTasks = (p: Peer) => on(p, async () => (await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM block_nodes k JOIN content_nodes t ON t.id = k.task_id WHERE k.note_id = $1 AND k.hidden_at IS NULL AND t.deleted_at IS NULL`, [id])).rows[0]!.n);
      const versionTexts = (p: Peer) => on(p, async () => (await q<{ text: string }>(
        `SELECT bl.content AS text FROM note_versions v JOIN blobs bl ON bl.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'
          ORDER BY v.clock_wall, v.clock_counter, v.ordinal`, [id])).rows.map((r) => r.text));
      const keptVersions = await versionTexts(b);
      const rowsBefore = await rows(b);
      const shownBefore = await loaded(b, id);
      await undo(b, renamed);
      expect(await rows(b), "paragraph rows after the undo").toBe(rowsBefore);
      expect(await liveTasks(b), "the other device's task").toBe("1");
      expect(await loaded(b, id)).toBe(shownBefore);
      const recorded = await versionTexts(b);
      const added = recorded.filter((t, i) => i >= keptVersions.length);
      const stored = await on(b, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown);
      expect(added.length, "the undo records one version").toBe(1);
      expect(added[0], "the version the undo records").toBe(stored);
      await settle(peers);
      const state = await agreed(peers, id);
      for (const word of ["Bw", "Aw run", ...(third ? ["Cw"] : [])]) expect(state.text, word).toContain(word);
      for (const p of peers) expect(await liveTasks(p), p.name).toBe("1");
    }, 600_000);
  });

  // The histories above rarely leave a merged view standing when an undo runs (their heads name different bases). Here every round starts from one text, so the
  // writes apart combine or collide, and one writer then undoes its own save over what it shows.
  it("random rounds on three real nodes: an undo, and its cancel, take only the words of the save undone", async () => {
    const SEED = seedFrom("SAVE_KEEPS_UNDO_SEED");
    const peers = await three();
    const [a, b, c] = peers;
    const rng = makeRng(SEED);
    const shuffled = <T>(xs: readonly T[]) => xs.map((x) => [rng.next(), x] as const).sort((x, y) => x[0] - y[0]).map(([, x]) => x);
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
    const id = made.id ?? made.node!.id;
    await exchange(a, b);
    await exchange(a, c);
    const typed: string[] = [];
    const trace: string[] = [];
    let merged = 0;
    for (let round = 0; round < 8; round++) {
      const writers = rng.chance(0.5) ? [...peers] : shuffled(peers).slice(0, 2);
      const paras = shuffled<Para>(["First", "Second", "Third", "Fourth"]);
      const p = rng.pick(writers);
      let own = "", event = "";
      for (const [i, w] of writers.entries()) {
        const word = `${w.name}r${round}y`, para = rng.chance(0.8) ? paras[i]! : paras[0]!;
        const replace = rng.chance(0.2);
        await save(w, id, replace ? (t) => (t.includes(`${para} paragraph.`) ? t.replace(`${para} paragraph.`, `${para} ${word}.`) : `${t}\n${word}\n`) : prefix(para, word));
        typed.push(word);
        trace.push(`${w.name} save ${para} ${word}${replace ? " (replace)" : ""}`);
        if (w === p) { own = word; event = await lastEdit(w, id); }
      }
      for (const w of shuffled(writers.filter((x) => x !== p))) { await exchange(w, p); trace.push(`${w.name} -> ${p.name}`); }
      const where = () => `SAVE_KEEPS_UNDO_SEED=${SEED}\n${trace.join("\n")}`;
      const kept = async (words: string[]) => {
        const state = { versions: await versions(p, id) }, text = await loaded(p, id);
        for (const word of words) expect(holds(state, word) || text.includes(word), `${word}\n${where()}`).toBe(true);
      };
      if (await viewKind(p, id) === "merged") merged++;
      const undone = await undoIfAny(p, event);
      trace.push(`${p.name} undo${undone ? "" : " (refused)"}`);
      const others = typed.filter((w) => w !== own);
      await kept(undone ? others : typed);
      if (undone && rng.chance(0.5) && await undoIfAny(p, undone)) {
        trace.push(`${p.name} cancels the undo`);
        await kept(typed);
      } else if (undone) typed.splice(typed.indexOf(own), 1);
      await settle(peers);
      const state = await agreed(peers, id);
      for (const word of typed) expect(holds(state, word) || state.text.includes(word), `${word} after the exchange\n${where()}`).toBe(true);
      // decided, so the next round starts from one text again: the words the decision ends are out of the count
      if (state.listed) { await keep(a, id); await settle(peers); trace.push("decide"); }
      const now = (await agreed(peers, id)).text;
      typed.splice(0, typed.length, ...typed.filter((w) => now.includes(w)));
    }
    expect(merged, `no round showed a merged view, SAVE_KEEPS_UNDO_SEED=${SEED}`).toBeGreaterThan(0);
  }, 1_800_000);

  // the model's copy of the rule's test of words (helpers/bodySaveModel.ts wordsIn) says what the database's says
  it("sync_words_in and wordsIn agree", async () => {
    const SEED = seedFrom("SAVE_KEEPS_WORDS_SEED");
    const rng = makeRng(SEED);
    const LINES = ["", " ", "a", "a ", "b", "c\r", "d\t", " a", "中文", "😀", "a b"];
    const text = () => Array.from({ length: rng.int(6) }, () => rng.pick(LINES)).join("\n");
    const pairs = Array.from({ length: 600 }, () => [text(), text()] as const);
    const [a] = await three();
    const said = await on(a, async () => (await q<{ ok: boolean }>(
      `SELECT sync_words_in(x ->> 0, x ->> 1) AS ok FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(x, n) ORDER BY n`, [JSON.stringify(pairs)])).rows.map((r) => r.ok));
    expect(said, `SAVE_KEEPS_WORDS_SEED=${SEED}`).toEqual(pairs.map(([v, t]) => wordsIn(v, t)));
    expect(new Set(said).size).toBe(2);
  }, 600_000);

  // Random saves and exchanges of three real nodes over several notes. Nothing is ever deleted, so every word typed is in some version each node holds.
  it("random histories on three real nodes: every word typed is held, and all agree", async () => {
    const SEED = seedFrom("SAVE_KEEPS_SEED");
    const NOTES = Number(process.env.SAVE_KEEPS_NOTES ?? 6);
    const peers = await three();
    const [a, b, c] = peers;
    for (let n = 0; n < NOTES; n++) {
      const rng = makeRng(SEED + n);
      const made = await on(a, () => a.call("POST", "/api/nodes", { title: `Plan ${n}`, markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
      const id = made.id ?? made.node!.id;
      await exchange(a, b);
      await exchange(a, c);
      const typed: string[] = [];
      const trace: string[] = [];
      for (let i = 0; i < 14; i++) {
        const p = rng.pick(peers);
        const roll = rng.next();
        if (roll >= 0.55 && roll < 0.7) {
          // undo (or, over an undo, cancel it): only the words that edit itself added may go
          const last = await on(p, async () => (await q<{ id: string; post: string | null; inverse: string | null }>(
            `SELECT e.id::text, b.content AS post, e.tx_meta->>'inverse_patch' AS inverse FROM domain_events e LEFT JOIN blobs b ON b.hash = e.payload->>'body_hash'
              WHERE e.target_id = $1 AND e.event_type = 'NODE_UPDATED' ORDER BY e.id DESC LIMIT 1`, [id])).rows[0]);
          if (!last?.post || !last.inverse || last.inverse === NO_INVERSE_PATCH) continue;
          // mostly after hearing another node, so the undo often runs over a view of two versions
          if (rng.chance(0.7)) {
            const from = rng.pick(peers.filter((x) => x !== p));
            await exchange(from, p);
            trace.push(`${from.name} -> ${p.name}`);
          }
          const pre = rebuildPreEventBody(last.post, last.inverse)!;
          const had = { versions: await versions(p, id) };
          const before = await loaded(p, id);
          const written = await undoIfAny(p, last.id);
          trace.push(`${p.name} undo ${last.id}${written ? "" : " (refused)"}`);
          if (!written) continue;
          const taken = typed.filter((word) => last.post!.includes(word) && !pre.includes(word));
          const after = { versions: await versions(p, id) };
          const now = await loaded(p, id);
          const where = `SAVE_KEEPS_SEED=${SEED} note ${n}\n${trace.join("\n")}`;
          for (const word of typed.filter((w) => !taken.includes(w))) {
            if (holds(had, word) || before.includes(word)) expect(holds(after, word) || now.includes(word), `${word} gone by an undo\n${where}`).toBe(true);
          }
          for (const word of taken) typed.splice(typed.indexOf(word), 1);
        } else if (roll < 0.55) {
          const word = `${p.name}w${n}x${i}y`, para = rng.pick(["First", "Second", "Third", "Fourth"] as const);
          // replacing the paragraph's noun makes two nodes' changes of one line collide, as adding before the line does not always
          const replace = rng.chance(0.3);
          await saveAsModelled(p, id, replace ? (t) => (t.includes(`${para} paragraph.`) ? t.replace(`${para} paragraph.`, `${para} ${word}.`) : `${t}\n${word}\n`) : prefix(para, word), `SAVE_KEEPS_SEED=${SEED} note ${n}\n${trace.join("\n")}`);
          typed.push(word);
          trace.push(`${p.name} save ${para} ${word}${replace ? " (replace)" : ""}`);
        } else {
          const to = rng.pick(peers.filter((x) => x !== p));
          await exchange(p, to);
          trace.push(`${p.name} -> ${to.name}`);
        }
      }
      await settle(peers);
      const where = `SAVE_KEEPS_SEED=${SEED} note ${n}\n${trace.join("\n")}`;
      const state = await agreed(peers, id);
      for (const word of typed) expect(holds(state, word), `${word}\n${where}`).toBe(true);
      if (state.listed) {
        await keep(a, id);
        await settle(peers);
        expect((await agreed(peers, id)).listed, where).toBe(false);
      }
    }
  }, 1_800_000);
});
