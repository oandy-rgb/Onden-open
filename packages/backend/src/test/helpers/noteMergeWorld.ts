// The small world the paragraph-merge tests write in: two to four nodes (each a database) holding one note of four paragraphs, written through the real routes
// and exchanged by change bundles (noteMergeNodes, noteMergeParents).
import { q } from "../../db.js";
import { onNode, type RealNode } from "./distSim/realNode.js";
import { exchange, manyPeers, type Peer } from "./stampedBundleWorld.js";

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
  for (let pass = 0; pass < 2; pass++) for (const from of peers) for (const to of peers) if (from !== to) await exchange(from, to);
}
export const views = (peers: Peer[], id: string) => Promise.all(peers.map(async (p) => ({ text: await loaded(p, id), kind: await kindOn(p, id) })));
