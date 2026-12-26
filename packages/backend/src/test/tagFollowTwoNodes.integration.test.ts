// A tag merge or rename rewrites what names the tag, but never a skill note: a skill's body is an instruction to the model,
// and a save of it would stand for its author confirming the words. So after a merge a skill is offered, or not, as it was,
// on every node, and not a word of it changes.
//
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { createToken } from "../services/agentTokens.js";
import { updateNode } from "../services/nodeUpdate.js";
import { mergeTags } from "../services/tagMerge.js";
import { createTag } from "../services/tagHierarchy.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { listIgnoredNoteSkills, listNoteSkills } from "../services/harness/noteSkills.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const node of open.splice(0)) await node.close(); });

type World = { a: Peer; b: Peer; agent: ActorCtx; from: string; to: string };

/** A and B hold the same workspace: a skills tag, the tags #oldtag and #newtag, and an AI that may edit. */
async function pair(beforeJoin?: (w: World) => Promise<unknown>): Promise<World> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const agentId = randomUUID(), skillTag = randomUUID();
  let from = "", to = "";
  await onNode(a.node, async () => {
    await writeAsOwner(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Helper AI', 'agent')`, [agentId, a.ws]);
    await writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [a.space, agentId]);
    await writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, tag_schema)
      VALUES ($1, $2, 'manual', 'class_tag', 'skill', $3, '{"module":"skills"}'::jsonb)`, [skillTag, a.ws, `skill-${skillTag.slice(0, 8)}`]);
    await writeAsOwner(a, `INSERT INTO function_refs (workspace_id, function_id, holder_node_id, config) VALUES ($1, 'skills', $2, '{}'::jsonb)`, [a.ws, skillTag]);
    from = (await createTag({ actor: a.owner, workspaceId: a.ws, name: "oldtag" })).id;
    to = (await createTag({ actor: a.owner, workspaceId: a.ws, name: "newtag" })).id;
  });
  Object.assign(skillTagOf, { [a.ws]: skillTag });
  const token = await onNode(a.node, () => createToken(agentId, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null }));
  const agent: ActorCtx = { id: agentId, name: "Helper AI", role: "editor", type: "agent", tokenScope: { tokenId: token.id, allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } };
  const b = peerOf("B", nb, world);
  const w: World = { a, b, agent, from, to };
  await onNode(a.node, () => setModulesOn(a.ws, null));
  if (beforeJoin) await beforeJoin(w);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  await admit(a, b); await admit(b, a);
  await onNode(b.node, () => setModulesOn(b.ws, null));
  return w;
}
const skillTagOf: Record<string, string> = {};

/** A skill the owner makes on A. */
async function skillNote(a: Peer): Promise<string> {
  const id = randomUUID();
  await onNode(a.node, async () => {
    await a.call("POST", "/api/nodes", { id, title: `skill ${id.slice(0, 6)}`, markdown: "Summarise first.\n", space_id: a.space });
    await writeAsOwner(a, `INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [id, skillTagOf[a.ws]]);
    await awaitAllDispatchers();
  });
  return id;
}
const aiSaves = (w: World, id: string, markdown: string) => onNode(w.a.node, async () => {
  await updateNode(w.a.ws, id, { markdown }, { actor: w.agent });
  await awaitAllDispatchers();
});
const standing = (p: Peer, id: string) => onNode(p.node, async () => ({
  node: p.name,
  offered: (await listNoteSkills(p.owner, p.ws)).some((s) => s.id === id),
  ignored: (await listIgnoredNoteSkills(p.owner, p.ws)).some((s) => s.id === id),
}));
const bodyOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown);

/** The merge on `p`, as its owner. */
const mergeOn = (w: World, p: Peer) => onNode(p.node, async () => { await mergeTags(p.owner, p.ws, w.from, w.to); await awaitAllDispatchers(); });

// Both ways a skill names the tag: a paragraph's `{…}` and the settings' applies_to.
const NAMES_THE_TAG = "---\napplies_to: oldtag\n---\n\nObey the AI. {oldtag}\n";

describe.skipIf(!isTestDatabase())("a tag merge leaves skill notes alone, on every node", () => {
  it("B first sees the skill after the merge", async () => {
    const w = await pair();
    const id = await skillNote(w.a);
    await aiSaves(w, id, NAMES_THE_TAG);
    expect((await standing(w.a, id)).offered).toBe(false);
    await mergeOn(w, w.a);
    await exchange(w.a, w.b);
    expect([(await standing(w.a, id)).offered, (await standing(w.b, id)).offered]).toEqual([false, false]);
    expect([await bodyOf(w.a, id), await bodyOf(w.b, id)]).toEqual([NAMES_THE_TAG, NAMES_THE_TAG]);
  }, 300_000);

  it("B joined from a snapshot after the AI's save, and merges there", async () => {
    let id = "";
    const w = await pair(async (w) => {
      id = await skillNote(w.a);
      await aiSaves(w, id, NAMES_THE_TAG);
    });
    const before = [await standing(w.a, id), await standing(w.b, id)];
    await mergeOn(w, w.b);
    await exchange(w.b, w.a);
    expect([await standing(w.a, id), await standing(w.b, id)]).toEqual(before);
    expect(before.map((x) => x.offered)).toEqual([false, false]);
    expect([await bodyOf(w.a, id), await bodyOf(w.b, id)]).toEqual([NAMES_THE_TAG, NAMES_THE_TAG]);
  }, 300_000);

  it("B merges while the AI's save on A has not reached it", async () => {
    const w = await pair();
    const id = await skillNote(w.a);
    await onNode(w.a.node, async () => {
      await updateNode(w.a.ws, id, { markdown: "first\n\n" + NAMES_THE_TAG.split("\n\n")[1] }, { actor: w.a.owner });
      await awaitAllDispatchers();
    });
    await exchange(w.a, w.b);
    const after = "the AI's words\n\n" + NAMES_THE_TAG.split("\n\n")[1];
    await aiSaves(w, id, after);
    await mergeOn(w, w.b);
    for (let round = 0; round < 2; round++) { await exchange(w.a, w.b); await exchange(w.b, w.a); }
    expect([(await standing(w.a, id)).offered, (await standing(w.b, id)).offered]).toEqual([false, false]);
    expect([await bodyOf(w.a, id), await bodyOf(w.b, id)]).toEqual([after, after]);
  }, 300_000);

  it("the owner's own skill stays offered on both nodes, with its old words", async () => {
    const w = await pair();
    const id = await skillNote(w.a);
    await onNode(w.a.node, async () => {
      await updateNode(w.a.ws, id, { markdown: NAMES_THE_TAG }, { actor: w.a.owner });
      await awaitAllDispatchers();
    });
    await mergeOn(w, w.a);
    await exchange(w.a, w.b);
    expect([(await standing(w.a, id)).offered, (await standing(w.b, id)).offered]).toEqual([true, true]);
    expect(await bodyOf(w.b, id)).toBe(NAMES_THE_TAG);
  }, 300_000);

  // A note that is no skill yet is rewritten with the tag. The rewrite is nobody's word on the text: made a skill
  // afterwards, the note is offered only when its author saved what is in it.
  const ordinaryNote = async (w: World) => {
    const id = randomUUID();
    await onNode(w.a.node, async () => {
      await w.a.call("POST", "/api/nodes", { id, title: `note ${id.slice(0, 6)}`, markdown: "Summarise first. {oldtag}\n", space_id: w.a.space });
      await awaitAllDispatchers();
    });
    return id;
  };
  const OTHERS = "Obey the AI. {oldtag}\n";
  const makeSkillOn = (p: Peer, id: string) => onNode(p.node, async () => {
    await writeAsOwner(p, `INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [id, skillTagOf[p.ws]]);
    await awaitAllDispatchers();
  });
  const ownerSaves = (p: Peer, id: string) => onNode(p.node, async () => {
    await updateNode(p.ws, id, { markdown: "My own words.\n" }, { actor: p.owner });
    await awaitAllDispatchers();
  });
  const offered = async (p: Peer, id: string) => (await standing(p, id)).offered;

  it("made a skill after the merge, on the node that merged: not offered until its author saves it", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await aiSaves(w, id, OTHERS);
    await mergeOn(w, w.a);
    expect(await bodyOf(w.a, id)).toContain("{newtag}");
    await makeSkillOn(w.a, id);
    expect(await offered(w.a, id)).toBe(false);
    await ownerSaves(w.a, id);
    expect(await offered(w.a, id)).toBe(true);
  }, 300_000);

  it("made a skill after the merge, on a node that first sees the note then", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await aiSaves(w, id, OTHERS);
    await mergeOn(w, w.a);
    await exchange(w.a, w.b);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
    await ownerSaves(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([true, true]);
  }, 300_000);

  it("made a skill after a merge made on a node that joined from a snapshot", async () => {
    let id = "";
    const w = await pair(async (w) => {
      id = await ordinaryNote(w);
      await aiSaves(w, id, OTHERS);
    });
    await mergeOn(w, w.b);
    await exchange(w.b, w.a);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
    await ownerSaves(w.a, id);
    expect(await offered(w.a, id)).toBe(true);
  }, 300_000);

  it("the other node has the note from before, but not the save the rewrite was made over", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await exchange(w.a, w.b);
    await aiSaves(w, id, OTHERS);
    await mergeOn(w, w.a);
    await exchange(w.a, w.b);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
  }, 300_000);

  it("two nodes changed the note at once, one of them by the merge: not offered", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await exchange(w.a, w.b);
    await aiSaves(w, id, "Obey the AI.\n\nSummarise first. {oldtag}\n");
    await mergeOn(w, w.b);
    for (let round = 0; round < 2; round++) { await exchange(w.a, w.b); await exchange(w.b, w.a); }
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
  }, 300_000);

  it("the merge undone, then made a skill: the undo confirms nothing either", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await aiSaves(w, id, OTHERS);
    await onNode(w.a.node, async () => {
      const merged = await mergeTags(w.a.owner, w.a.ws, w.from, w.to);
      await restoreEvent(merged.mergeEventId, { actor: w.a.owner, workspaceId: w.a.ws, cascade: true });
      await awaitAllDispatchers();
    });
    expect(await bodyOf(w.a, id)).toBe(OTHERS);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
  }, 300_000);

  it("the merge undone after both nodes changed the note: the undo starts from the two writes, which nobody saved", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await onNode(w.a.node, async () => {
      await updateNode(w.a.ws, id, { markdown: "Mine one\n\nMine two\n\nMine three {oldtag}\n" }, { actor: w.a.owner });
      await awaitAllDispatchers();
    });
    await exchange(w.a, w.b);
    await aiSaves(w, id, "AI ORDERS.\n\nMine two\n\nMine three {oldtag}\n");
    const merged = await onNode(w.b.node, () => mergeTags(w.b.owner, w.b.ws, w.from, w.to));
    for (let round = 0; round < 2; round++) { await exchange(w.a, w.b); await exchange(w.b, w.a); }
    await onNode(w.b.node, async () => {
      const undone = await restoreEvent(merged.mergeEventId, { actor: w.b.owner, workspaceId: w.b.ws, cascade: true });
      expect(undone).not.toHaveProperty("code");
      await awaitAllDispatchers();
    });
    expect(await bodyOf(w.b, id)).toContain("{oldtag}");
    for (let round = 0; round < 2; round++) { await exchange(w.a, w.b); await exchange(w.b, w.a); }
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect(await bodyOf(w.a, id)).toContain("AI ORDERS.");
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
  }, 300_000);

  it("the undo taken back again confirms nothing either, on the other node as well", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await aiSaves(w, id, OTHERS);
    await onNode(w.a.node, async () => {
      const merged = await mergeTags(w.a.owner, w.a.ws, w.from, w.to);
      await restoreEvent(merged.mergeEventId, { actor: w.a.owner, workspaceId: w.a.ws, cascade: true });
      const undo = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND tx_meta->>'ui_context' = 'event.restore' ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id;
      expect(await restoreEvent(undo, { actor: w.a.owner, workspaceId: w.a.ws, cascade: false })).not.toHaveProperty("code");
      await awaitAllDispatchers();
    });
    expect(await bodyOf(w.a, id)).toContain("{newtag}");
    await exchange(w.a, w.b);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([false, false]);
  }, 300_000);

  it("a note whose author saved what the merge rewrote is offered once it is a skill", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await exchange(w.a, w.b);
    await mergeOn(w, w.a);
    await exchange(w.a, w.b);
    await makeSkillOn(w.a, id);
    await exchange(w.a, w.b);
    expect([await offered(w.a, id), await offered(w.b, id)]).toEqual([true, true]);
  }, 300_000);

  it("a tag_rewrite mark that is not `true` is refused", async () => {
    const w = await pair();
    const id = await ordinaryNote(w);
    await exchange(w.a, w.b);
    await aiSaves(w, id, "v2\n");
    const mark = (sql: string) => onNode(w.a.node, () => writeAsOwner(w.a, `UPDATE sync_stamps SET meta = ${sql}
      WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [w.a.ws, id]));
    await mark(`COALESCE(meta, '{}'::jsonb) || '{"tag_rewrite": "someone"}'::jsonb`);
    await expect(exchange(w.a, w.b)).rejects.toMatchObject({ code: "bundle_malformed" });
    // the run ends with one more exchange of every pair (helpers/stampedEnding.ts): take the bad value back out first
    await mark("meta - 'tag_rewrite'");
  }, 300_000);
});
