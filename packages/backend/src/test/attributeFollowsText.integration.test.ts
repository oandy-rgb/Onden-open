// An attribute a note's text gives it follows what the person chose of the text: three devices, any order of arrival, the attribute says what the shown body says and
// holds no other version (services/bodyAttributeHeads.ts, spine/noteConflicts.ts, migration 337). One a person set by hand is listed for them to choose instead.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { callTool } from "../services/agentTools/index.js";
import { awaitAllDispatchers, runDispatcherCatchup } from "../services/dispatcherQueue.js";
import { bodyAttributes } from "../services/nodes.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { exchange, threePeers, type Peer, settleOver } from "./helpers/stampedBundleWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { sha256Hex } from "../utils.js";
import { seedFrom } from "./helpers/propsConfig.js";
import type { ActorCtx } from "../types.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

const open: RealNode[] = [];
afterEach(() => { vi.useRealTimers(); });
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A note: the frontmatter `stage` (none: no frontmatter) over two paragraphs far enough apart to be changed separately. */
const text = (stage: string | null, first = "First.", last = "Last.") =>
  `${stage === null ? "" : `---\nstage: ${stage}\n---\n`}# Plan\n\n${first}\n\nMiddle one.\n\nMiddle two.\n\n${last}\n`;
const BASE = text("s1");

const settled = (p: Peer) => onNode(p.node, () => awaitAllDispatchers());
const loaded = async (p: Peer, id: string) => (await onNode(p.node, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const stageOf = (p: Peer, id: string, key = "stage") => onNode(p.node, async () => (await q<{ v: string }>(`SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, key])).rows[0]?.v ?? null);
/** The other versions held of the attribute: all of them, or only those whose value is not the one shown (an equal value is no conflict). */
const heads = (p: Peer, id: string, key: string, differing: boolean) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads h WHERE h.workspace_id = $1 AND h.table_name = 'node_attributes' AND h.row_key = $2 AND h.field = 'value'
      AND (NOT $3 OR h.deleted OR h.value IS DISTINCT FROM (SELECT a.value FROM node_attributes a WHERE a.node_id::text || '/' || a.key = h.row_key))`,
  [p.ws, `${id}/${key}`, differing])).rows[0]!.n));
const otherVersions = (p: Peer, id: string, key = "stage") => heads(p, id, key, false);
const otherValues = (p: Peer, id: string, key = "stage") => heads(p, id, key, true);
type Listed = { note_id: string; parts: string[]; fields?: { name: string; shown: string; others: string[] }[] };
const listed = async (p: Peer, id: string) => (await onNode(p.node, () => p.call("GET", "/api/sync/conflicts")) as { notes: Listed[] }).notes.find((n) => n.note_id === id) ?? null;
const keep = async (p: Peer, id: string) => {
  const kept = await onNode(p.node, () => p.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {})) as { kept: number };
  await settled(p);
  return kept;
};
/** A person's save of `markdown`, made from `base` (recorded on the stamp, so the heads can be merged). */
async function save(p: Peer, id: string, markdown: string, base: string): Promise<void> {
  await onNode(p.node, () => p.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: base }));
  await onNode(p.node, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
    WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id, sha256Hex(base)]));
  await settled(p);
}
/** Two devices that each saved twice hold texts with no common base to merge from: the note shows the later one. */
async function saveTwice(p: Peer, id: string, markdown: string): Promise<void> {
  const between = BASE.replace("Middle two.", `Middle two, on ${p.name}.`);
  await save(p, id, between, BASE);
  await save(p, id, markdown, between);
}
const byHand = async (p: Peer, id: string, value: string) => { await onNode(p.node, () => p.call("PUT", `/api/nodes/${id}/attributes/stage`, { value })); await settled(p); };
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Every pair both ways, in `order`, until a round stores nothing. */
async function spread(peers: Peer[], order: readonly (readonly [number, number])[] = [[0, 1], [1, 2], [2, 0], [1, 0], [2, 1], [0, 2]]): Promise<void> {
  await settleOver(order.map(([from, to]) => [peers[from]!, peers[to]!] as const));
}

/** Three devices holding one note with BASE, its `stage` derived. */
async function world(): Promise<{ peers: [Peer, Peer, Peer]; id: string }> {
  const peers = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
  const made = await onNode(peers[0].node, () => peers[0].call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: peers[0].space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await settled(peers[0]);
  await spread(peers);
  return { peers, id };
}

/** An AI operator of `p`'s workspace whose writes apply, a member of the note's space there. */
const aiOn = (p: Peer): Promise<ActorCtx> => onNode(p.node, async () => {
  const actor = await persistActor(p.ws, { id: "", name: "Claude", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'edit')`, [p.space, actor.id]);
  return { ...actor, tokenScope: undefined };
});
const aiSave = async (p: Peer, actor: ActorCtx, id: string, markdown: string) => {
  // Half a minute after the last person's save: sooner, the paragraph counts as being typed in and the AI's change is a suggestion.
  // Once a test: thirty of them would put this clock further ahead than another device accepts.
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000);
  }
  const base_markdown = await loaded(p, id);
  await onNode(p.node, () => callTool("updateNode", { id, markdown, base_markdown }, { actor, workspaceId: p.ws }));
  await settled(p);
};

/** Every device: `stage` is what the shown body gives, and no version of it with another value is held. */
async function expectFollows(peers: Peer[], id: string, expected: string | null): Promise<void> {
  for (const p of peers) {
    const given = bodyAttributes(await loaded(p, id)).get("stage")?.value ?? null;
    expect(given, `${p.name}: the shown body`).toBe(expected);
    expect(await stageOf(p, id), `${p.name}: the attribute`).toBe(expected);
    expect(await otherValues(p, id), `${p.name}: other values`).toBe(0);
    expect(await listed(p, id), `${p.name}: listed`).toBeNull();
  }
}

describe.skipIf(!isTestDb)("an attribute the text gives follows the chosen text", () => {
  it("two devices change one `stage:`: keeping a version ends the attribute's versions everywhere, and an AI's next saves change it", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2"), BASE);
    await tick();
    await save(a, id, text("s3"), BASE);
    await spread(peers);
    expect(await otherVersions(a, id)).toBeGreaterThan(0);
    await keep(a, id);
    await spread(peers);
    await expectFollows(peers, id, "s3");
    const ai = await aiOn(a);
    for (let n = 0; n < 10; n++) await aiSave(a, ai, id, text(`ai${n}`));
    expect(await stageOf(a, id)).toBe("ai9");
  }, 600_000);

  it("the two versions give one value: they are no conflict and are not written again", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2", "Bravo rewrote the opening."), BASE);
    await tick();
    await save(a, id, text("s2", "Alpha has another one."), BASE);
    await spread(peers);
    expect(await otherVersions(a, id)).toBeGreaterThan(0);
    expect(await listed(a, id)).toEqual(expect.objectContaining({ parts: ["text"] }));
    expect((await keep(a, id)).kept, "only the body was written").toBe(1);
    await spread(peers);
    await expectFollows(peers, id, "s2");
  }, 600_000);

  it("the chosen text no longer has the field: the attribute is removed", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2"), BASE);
    await tick();
    await save(a, id, text("s3"), BASE);
    await save(a, id, text(null), text("s3"));
    await spread(peers);
    await keep(a, id);
    await spread(peers);
    await expectFollows(peers, id, null);
  }, 600_000);

  it("different lines merge cleanly: nothing is listed, the attribute says the merged text, and an AI may write", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2"), BASE);
    await tick();
    await save(a, id, text("s1", "First.", "Last, by A."), BASE);
    await spread(peers);
    await expectFollows(peers, id, "s2");
  }, 600_000);

  it("a person's save that leaves the field alone ends the versions a merged text left", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await save(b, id, text("s2", "First, by B."), BASE);
    await tick();
    await save(a, id, text("s2", "First.", "Last, by A."), BASE);
    await spread(peers);
    expect(await listed(c, id)).toBeNull();
    const merged = await loaded(c, id);
    await save(c, id, merged.replace("Middle one.", "Middle one, by C."), merged);
    await spread(peers);
    await expectFollows(peers, id, "s2");
  }, 600_000);

  it("frontmatter on one device, an inline value on the other, merged cleanly: listed, and keeping gives what the merged text gives", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    // neither had `owner`: each device makes it, the later one inline
    await save(a, id, BASE.replace("stage: s1", "stage: s1\nowner: front"), BASE);
    await tick();
    await save(b, id, BASE.replace("Last.", "Last.\n\nowner:: inline"), BASE);
    await spread(peers);
    expect(bodyAttributes(await loaded(c, id)).get("owner")?.value, "the merged text gives the frontmatter's").toBe("front");
    expect(await listed(c, id)).toEqual(expect.objectContaining({ parts: ["other"], fields: [{ name: "owner", shown: "front", others: ["inline"] }] }));
    expect((await keep(c, id)).kept).toBeGreaterThan(0);
    await spread(peers);
    for (const p of peers) expect([await stageOf(p, id, "owner"), await otherVersions(p, id, "owner"), await listed(p, id)], p.name).toEqual(["front", 0, null]);
    const chosen = await onNode(c.node, async () => (await q<{ under: string | null }>(
      `SELECT e.triggered_by_event_id::text AS under FROM domain_events e WHERE e.workspace_id = $1 AND e.target_id = $2 AND e.event_type = 'ATTRIBUTE_SET' AND e.tx_meta->>'ui_context' = 'sync.conflict.follow_text'`, [c.ws, id])).rows);
    const choice = await onNode(c.node, async () => (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_VERSION_CHOSEN'`, [c.ws, id])).rows[0]!.id);
    expect(chosen, "the attribute's event hangs under the choice").toEqual([{ under: choice }]);
  }, 600_000);

  it("the same value set by hand is the person's from then on: it no longer follows the text", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2"), BASE);
    await byHand(b, id, "s2");
    await tick();
    await save(a, id, text("s3"), BASE);
    await spread(peers);
    expect(await listed(a, id)).toEqual(expect.objectContaining({ fields: [{ name: "stage", shown: "s3", others: ["s2"] }] }));
  }, 600_000);

  it("one device sets it by hand, one in the text: listed with both values, and keeping ends it with the value shown", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await byHand(b, id, "by-hand");
    await tick();
    await save(a, id, text("s3"), BASE);
    await spread(peers);
    for (const p of peers) {
      expect(await listed(p, id), p.name).toEqual(expect.objectContaining({ parts: ["other"], fields: [{ name: "stage", shown: "s3", others: ["by-hand"] }] }));
    }
    expect((await keep(a, id)).kept).toBe(1);
    await spread(peers);
    for (const p of peers) {
      expect([await stageOf(p, id), await otherVersions(p, id), await listed(p, id)], p.name).toEqual(["s3", 0, null]);
      expect(await stampSource(p, id, "value"), `${p.name}: the kept version's source`).toBe("frontmatter");
    }
  }, 600_000);

  it("thirty AI saves while the attribute waits leave one row, and one recalculation after the choice", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await byHand(b, id, "by-hand");
    await tick();
    await save(a, id, text("s3"), BASE);
    await spread(peers);
    const ai = await aiOn(a);
    for (let n = 0; n < 30; n++) await aiSave(a, ai, id, text(`ai${n}`));
    const pending = () => onNode(a.node, async () => (await q(`SELECT 1 FROM dispatcher_pending WHERE workspace_id = $1 AND node_id = $2`, [a.ws, id])).rows.length);
    expect(await pending()).toBe(1);
    expect(await stageOf(a, id)).toBe("s3");
    const sets = () => onNode(a.node, async () => Number((await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'ATTRIBUTE_SET' AND payload->>'key' = 'stage' AND actor_id = $3`, [a.ws, id, ai.id])).rows[0]!.n));
    expect(await sets()).toBe(0);
    await keep(a, id);
    await onNode(a.node, () => runDispatcherCatchup());
    expect(await pending()).toBe(0);
    expect(await stageOf(a, id)).toBe("ai29");
    expect(await sets(), "recalculated once").toBe(1);
  }, 600_000);

  it("the chosen text never changed the field, the other one did: the attribute says the chosen text's value", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await saveTwice(b, id, text("s2"));
    await tick();
    await saveTwice(a, id, text("s1", "Alpha has another one."));
    // the record of the edits is gone, so nothing says what both came from: with it these two are merged, field and paragraph, and there is nothing to choose
    for (const p of [a, b]) await onNode(p.node, () => q(`DELETE FROM note_body_edits WHERE note_id = $1`, [id]));
    await spread(peers);
    expect(await loaded(a, id), "A shows its own text").toContain("stage: s1");
    await keep(a, id);
    await spread(peers);
    await expectFollows(peers, id, "s1");
  }, 600_000);

  it("the chosen text dropped the line, the other one changed the value: the attribute is removed", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await save(b, id, text("s2"), BASE);
    await tick();
    await save(a, id, text(null), BASE);
    await spread(peers);
    await keep(a, id);
    await spread(peers);
    await expectFollows(peers, id, null);
  }, 600_000);

  it("two versions with one value are no conflict: a later change by one device alone wins, nothing is listed and an AI may write", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await save(b, id, text("same", "First, by B."), BASE);
    await tick();
    await save(a, id, text("same", "First.", "Last, by A."), BASE);
    await spread(peers);
    const bSaw = await loaded(b, id);
    await save(b, id, bSaw.replace("stage: same", "stage: B1"), bSaw);
    await tick();
    const aSaw = await loaded(a, id);
    await save(a, id, aSaw.replace("Middle one.", "Middle one, by A."), aSaw);
    await spread(peers);
    for (const p of peers) expect([await stageOf(p, id), await listed(p, id)], p.name).toEqual(["B1", null]);
    // the two bodies are merged but not saved, which refuses an AI's write of the body whatever the attribute holds; a person's save ends that
    const merged = await loaded(c, id);
    await save(c, id, merged.replace("Middle two.", "Middle two, by C."), merged);
    await spread(peers);
    const ai = await aiOn(a);
    await aiSave(a, ai, id, (await loaded(a, id)).replace("stage: B1", "stage: by-ai"));
    expect(await stageOf(a, id)).toBe("by-ai");
  }, 600_000);

  // the choice is over another attribute, so no save of the note writes over the value on a device that only received it
  it("a choice leaves a value set by hand alone, also where it was only received, and one the text never named", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await byHand(c, id, "HAND");
    await onNode(c.node, () => c.call("PUT", `/api/nodes/${id}/attributes/owner`, { value: "me" }));
    await settled(c);
    await spread(peers);
    await onNode(b.node, () => b.call("PUT", `/api/nodes/${id}/attributes/mood`, { value: "by B" }));
    await tick();
    await onNode(a.node, () => a.call("PUT", `/api/nodes/${id}/attributes/mood`, { value: "by A" }));
    await spread(peers);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await spread(peers);
    for (const p of peers) expect([await stageOf(p, id), await stageOf(p, id, "owner"), await listed(p, id)], p.name).toEqual(["HAND", "me", null]);
  }, 600_000);

  it("a frontmatter list, one item added on each device: listed, and keeping gives what the merged text gives", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    const list = (items: string[]) => BASE.replace("stage: s1", `stage: s1\ncrew:\n${items.map((i) => `  - ${i}`).join("\n")}`);
    const five = ["one", "two", "three", "four", "five"];
    await save(a, id, list(five), BASE);
    await spread(peers);
    await save(b, id, list(["zero", ...five]), list(five));
    await tick();
    await save(a, id, list([...five, "six"]), list(five));
    await spread(peers);
    const given = bodyAttributes(await loaded(c, id)).get("crew")!.value;
    expect(await listed(c, id)).toEqual(expect.objectContaining({ fields: [expect.objectContaining({ name: "crew", shown: given })] }));
    await keep(c, id);
    await spread(peers);
    for (const p of peers) expect([await stageOf(p, id, "crew"), await listed(p, id)], p.name).toEqual([given, null]);
  }, 600_000);

  // Keeping a text without the field removes the attribute; a device that had not received that keeps a later text that has it.
  it("an attribute a chosen text removed comes back with the text a later choice keeps", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await chooseATextWithoutTheField(a, b, peers, id);
    expect(await stageOf(a, id)).toBeNull();
    await tick();
    await save(c, id, text("s7"), await loaded(c, id));
    await save(c, id, text("s8"), text("s7"));
    await spread(peers);
    expect(await stageOf(c, id), "the removal holds until someone chooses").toBeNull();
    await keep(c, id);
    await spread(peers);
    await expectFollows(peers, id, "s8");
  }, 600_000);

  it.each([["by hand", false], ["by a stamp that names no source", true]])("an attribute removed %s is not written back by a choice", async (_how, unnamed) => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await saveTwice(b, id, text("s1", "Bravo has one."));
    await tick();
    await saveTwice(a, id, text("s1", "Alpha has another one."));
    await spread(peers);
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${id}/attributes/stage`));
    await settled(a);
    await spread(peers);
    // every device: an older removal names no source anywhere
    if (unnamed) for (const p of peers) await onNode(p.node, () => q(`UPDATE sync_stamps SET meta = meta - 'source' WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = '*'`, [p.ws, `${id}/stage`]));
    else expect(await stampSource(a, id, "*")).toBe("ui");
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await spread(peers);
    for (const p of peers) expect(await stageOf(p, id), p.name).toBeNull();
  }, 600_000);

  // The removal of a chosen text and a value written again before the two devices meet.
  it("a text removed the field on one device, which writes it again before the exchange: every device holds the same", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await chooseATextWithoutTheField(a, b, peers, id);
    await tick();
    await save(a, id, text("s9"), await loaded(a, id));
    await spread(peers);
    await expectSameAttribute(peers, id);
  }, 600_000);

  it("removed by hand on one device and set to the same value by hand on another: every device keeps the same stamps", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${id}/attributes/stage`));
    await settled(a);
    await tick();
    await byHand(b, id, "s1");
    await spread(peers);
    const saw = await loaded(b, id);
    await save(b, id, saw.replace("Middle one.", "Middle one, by B."), saw);
    await spread(peers);
    await expectSameAttribute(peers, id);
  }, 600_000);

  // C and B set it by hand, A writes C's value in the text later: kept, it is C's person value too, and no later choice over another part hands it to the text.
  it("a kept value that someone also set by hand stays the person's: a later text and a later choice leave it", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await byHand(c, id, "x");
    await tick();
    await byHand(b, id, "y");
    await tick();
    await save(a, id, text("x"), BASE);
    await spread(peers);
    expect(await listed(a, id)).toEqual(expect.objectContaining({ fields: [{ name: "stage", shown: "x", others: ["y"] }] }));
    await keep(a, id);
    await spread(peers);
    // A's row too: its source follows the value received (stampedMerge/dbAttributeSource.ts)
    expect(await valuesAndSources(peers, id)).toEqual(peers.map(() => ["x", "ui", "ui"]));
    const saw = await loaded(b, id);
    await save(b, id, saw.replace("stage: x", "stage: z"), saw);
    await spread(peers);
    expect(await valuesAndSources(peers, id)).toEqual(peers.map(() => ["x", "ui", "ui"]));
    for (const p of peers) expect(await listed(p, id), p.name).toBeNull();
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${id}`, { title: "Plan by B" }));
    await tick();
    await onNode(c.node, () => c.call("PATCH", `/api/nodes/${id}`, { title: "Plan by C" }));
    await spread(peers);
    expect(await listed(c, id)).toEqual(expect.objectContaining({ parts: ["title"] }));
    await keep(c, id);
    await spread(peers);
    expect(await valuesAndSources(peers, id)).toEqual(peers.map(() => ["x", "ui", "ui"]));
  }, 600_000);

  // A derived a text value before it received the one set by hand: the choice must not say the kept value came from the text.
  it("a value set by hand, received and then kept, is not rewritten by the text at the next choice", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await save(b, id, text("s2"), BASE);
    await tick();
    await byHand(c, id, "HAND");
    await exchange(b, a);
    await settled(a);
    await exchange(c, a);
    await settled(a);
    await keep(a, id);
    await spread(peers);
    // the rows of A and B, which derived `s2` before receiving HAND, say `ui` with it
    const kept = peers.map(() => ["HAND", "ui", "ui"]);
    expect(await valuesAndSources(peers, id)).toEqual(kept);
    await onNode(b.node, () => b.call("PUT", `/api/nodes/${id}/attributes/mood`, { value: "by B" }));
    await tick();
    await onNode(a.node, () => a.call("PUT", `/api/nodes/${id}/attributes/mood`, { value: "by A" }));
    await spread(peers);
    expect((await keep(a, id)).kept).toBeGreaterThan(0);
    await spread(peers);
    expect(await valuesAndSources(peers, id)).toEqual(kept);
  }, 600_000);

  // A value made with its attribute has its source on the row's making alone.
  it.each([
    ["made by hand, the value kept", "panel-last", "me", "ui"],
    ["made by hand with the value the text gives later", "same-and-another", "me", "ui"],
    ["made by the text, the value kept", "text-last", "doc", "frontmatter"],
  ])("a kept value %s: the choice names its source", async (_how, order, value, source) => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    const panel = (p: Peer, v: string) => onNode(p.node, async () => { await p.call("PUT", `/api/nodes/${id}/attributes/owner`, { value: v }); await awaitAllDispatchers(); });
    const written = (v: string) => save(a, id, BASE.replace("stage: s1", `stage: s1\nowner: ${v}`), BASE);
    if (order === "panel-last") { await written("doc"); await tick(); await panel(b, "me"); }
    else if (order === "text-last") { await panel(b, "me"); await tick(); await written("doc"); }
    else { await panel(b, "me"); await tick(); await panel(c, "other"); await tick(); await written("me"); }
    await spread(peers);
    await keep(a, id);
    await spread(peers);
    for (const p of peers) expect([await stageOf(p, id, "owner"), await stampSource(p, id, "value", "owner")], p.name).toEqual([value, source]);
  }, 600_000);

  // Random: what each device does to the one frontmatter field and two paragraphs, in what order the writes arrive, and who chooses.
  // 90215 is kept fixed: two devices made one value and one of them changed it again, the history that once listed a conflict nobody had made
  const seeds = [...[0, 1, 2, 3, 4, 5].map((run) => seedFrom("FOLLOW_SEED") + run), 90215, 1102, 1104, 3301];
  it.each(seeds)("random history %i: after the choice every device's attribute says its shown text, with no other value", async (seed) => {
    // replay a red one: FOLLOW_SEED=<the seed in the title>
    let state = seed % 2147483646 + 1;
    const below = (n: number) => { state = state * 48271 % 2147483647; return state % n; };
    const { peers, id } = await world();
    const log: string[] = [];
    for (let round = 0; round < 2; round++) {
      for (const i of [0, 1, 2].sort(() => below(3) - 1)) {
        const p = peers[i]!;
        const before = await loaded(p, id);
        const stage = bodyAttributes(before).get("stage")?.value ?? null;
        const kind = below(4);
        const mark = `${p.name}${round}`;
        const after = kind === 0 ? before.replace(/stage: \S+/, `stage: ${mark}`)
          : kind === 1 ? before.replace(/stage: \S+/, `stage: ${below(2) ? "same" : mark}`).replace(/Middle one[^\n]*/, `Middle one by ${mark}.`)
          : kind === 2 ? before.replace(/Middle two[^\n]*/, `Middle two by ${mark}.`) : before;
        log.push(`${p.name}:${kind} (${stage})`);
        if (after !== before) await save(p, id, after, before);
        await tick();
      }
      const order = ([[0, 1], [1, 2], [2, 0], [1, 0], [2, 1], [0, 2]] as [number, number][]).sort(() => below(3) - 1);
      log.push(order.map((o) => o.join("")).join(" "));
      await spread(peers, order);
      const chooser = peers[below(3)]!;
      if (await listed(chooser, id)) { log.push(`${chooser.name} keeps`); await keep(chooser, id); await spread(peers, order); }
      const expected = bodyAttributes(await loaded(peers[0], id)).get("stage")?.value ?? null;
      for (const p of peers) {
        const why = `seed ${seed}, ${p.name}: ${log.join("; ")}`;
        expect(bodyAttributes(await loaded(p, id)).get("stage")?.value ?? null, why).toBe(expected);
        expect(await stageOf(p, id), why).toBe(expected);
        // a merged body not yet saved keeps its versions
        if (await listed(p, id) === null && await bodyVersions(p, id) === 0) expect(await otherValues(p, id), why).toBe(0);
      }
    }
  }, 900_000);
});

async function bodyVersions(p: Peer, id: string): Promise<number> {
  return onNode(p.node, async () => Number((await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id])).rows[0]!.n));
}

/** B changes the field; A changes it, then takes its line out; A keeps its own text, which has no such field. C holds both versions of the text. */
async function chooseATextWithoutTheField(a: Peer, b: Peer, peers: Peer[], id: string): Promise<void> {
  await save(b, id, text("s2"), BASE);
  await tick();
  await save(a, id, text("s3"), BASE);
  await save(a, id, text(null), text("s3"));
  await spread(peers);
  await keep(a, id);
}

/** The source the attribute's stamp of `field` names ('value': the value's last write; '*': the row's making or removal). */
const stampSource = (p: Peer, id: string, field: "value" | "*", key = "stage") => onNode(p.node, async () => (await q<{ s: string | null }>(
  `SELECT meta ->> 'source' AS s FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = $3`, [p.ws, `${id}/${key}`, field])).rows[0]?.s ?? null);

/** Per device, `stage`: its value, the source its value stamp names, the source its own row holds. */
const valuesAndSources = async (peers: Peer[], id: string) => {
  const out: (string | null)[][] = [];
  for (const p of peers) {
    out.push([await stageOf(p, id), await stampSource(p, id, "value"), await onNode(p.node, async () =>
      (await q<{ s: string }>(`SELECT source AS s FROM node_attributes WHERE node_id = $1 AND key = 'stage'`, [id])).rows[0]?.s ?? null)]);
  }
  return out;
};

/** Every device: the same value of `stage`, the same stamps and other versions of it, the same listing. */
async function expectSameAttribute(peers: Peer[], id: string): Promise<void> {
  const of = async (p: Peer) => ({
    value: await stageOf(p, id),
    listed: (await listed(p, id))?.fields ?? null,
    stamps: await onNode(p.node, async () => (await q(
      `SELECT field, origin, seq::text AS seq, deleted, kept_value::text AS kept, NULL AS value FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2
       UNION ALL SELECT field, origin, seq::text, deleted, NULL, value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2
       ORDER BY 1, 2, 3`, [p.ws, `${id}/stage`])).rows),
  });
  const first = await of(peers[0]!);
  for (const p of peers.slice(1)) expect(await of(p), p.name).toEqual(first);
}
