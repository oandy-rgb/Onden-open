// The small world the paragraph-merge tests write in: two to four nodes (each a database) holding one note of four paragraphs, written through the real routes
// and exchanged by change bundles (noteMergeNodes, noteMergeParents), and what the randomized runs read back from a node (noteMergeChaos, noteMergeManyNodes).
import { q } from "../../db.js";
import { stopWaitingForHistory } from "../../services/stampedJoin.js";
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { onNode, type RealNode } from "./distSim/realNode.js";
import { exchange, manyPeers, type Peer, settleOver, everyPair } from "./stampedBundleWorld.js";

export const MERGE_NOTE_TEXT = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n";
export const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
export const loaded = async (p: Peer, id: string): Promise<string> => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
export const kindOn = (p: Peer, id: string) => on(p, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "single");
/** What the save conflicts of the note said, on this node. */
export const saidOn = (p: Peer, id: string) => on(p, async () =>
  JSON.stringify((await q(`SELECT payload FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id = $1`, [id])).rows));
export async function savedFrom(p: Peer, id: string, change: (text: string) => string): Promise<void> {
  const base = await loaded(p, id);
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: change(base), base_markdown: base }));
}
export async function mergeWorld(open: RealNode[], count: number): Promise<{ peers: Peer[]; id: string }> {
  const peers = await manyPeers(open, count);
  const [a] = peers as unknown as [Peer];
  const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: MERGE_NOTE_TEXT, space_id: a.space })) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  for (const p of peers.slice(1)) await exchange(a, p);
  return { peers, id };
}
export async function exchangeAll(peers: Peer[]): Promise<void> {
  await settleOver(everyPair(peers));
}
export const views = (peers: Peer[], id: string) => Promise.all(peers.map(async (p) => ({ text: await loaded(p, id), kind: await kindOn(p, id) })));

/** A view that asks a person to decide. */
export const asks = (kind: string) => kind === "conflict" || kind === "needs-decision";
/** Every text this node can give back for the note: each version, and each edit of the log applied to the version it was made on. */
export async function textsKept(p: Peer, id: string): Promise<Set<string>> {
  return on(p, async () => {
    const versions = (await q<{ key: string; text: string }>(
      `SELECT v.version_key AS key, b.content AS text FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows;
    const byKey = new Map(versions.map((v) => [v.key, v.text]));
    const kept = new Set(byKey.values());
    for (const e of (await q<{ parent: string; ops: BodyEditOp[] }>(`SELECT parent_keys[1] AS parent, ops FROM note_body_edits WHERE note_id = $1`, [id])).rows) {
      const parent = byKey.get(e.parent);
      const text = parent === undefined ? null : applyBodyEditOps(parent, e.ops);
      if (text !== null) kept.add(text);
    }
    return kept;
  });
}

/** `p` as a device that joined by snapshot and whose person stopped waiting for the earlier versions, by the real call. The world's devices took the
 *  history part, so the join is put back to "arriving" and the history numbers it raised are taken away first. */
export const stopKeepingEarlierVersions = (p: Peer) => on(p, async () => {
  await q(`UPDATE sync_join SET history_state = 'arriving' WHERE workspace_id = $1`, [p.ws]);
  await q(`UPDATE sync_origins SET have = have - 'note_versions' WHERE workspace_id = $1`, [p.ws]);
  await stopWaitingForHistory(p.owner, p.ws);
});
