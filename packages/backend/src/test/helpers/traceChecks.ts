// What a run of random writes and exchanges is judged by, under a name a trace carries (helpers/operationTrace.ts `check`): the random test that draws the
// run and the replay of its trace judge it by the same function.
import { expect } from "vitest";
import { q } from "../../db.js";
import { readTagCatalog } from "../../services/tagCatalog.js";
import { tagIdForWrittenName } from "../../services/tagHierarchy.js";
import { assertCanonicalStores } from "./canonicalStore.js";
import { onNode } from "./distSim/realNode.js";
import { exchange, peerStateOf, resendAll, type Peer, type Peers } from "./stampedBundleWorld.js";

/** Every carried stamp and head of the workspace the owner's scope holds, with its saw and meta, byte for byte (stampedBundleWorld peerStateOf: the rows of spaces the
 *  owner is not a member of never travel). The values are compared by the ending (helpers/stampedEnding.ts), the parents a note shows by `parentsOf`. */
export const sawsOf = async (p: Peer) => { const st = await peerStateOf(p); return [JSON.stringify(st.stamps), JSON.stringify(st.heads)]; };
/** Every note's parent on `p`: the one it shows (parent_id, no unit: derived on each node, migration 297) and the one its write named (written_parent_id, the unit). */
const parentsOf = (p: Peer) => onNode(p.node, async () => new Map((await q<{ id: string; r: string }>(
  `SELECT id::text, COALESCE(parent_id::text, '-') || ' ' || COALESCE(written_parent_id::text, '-') AS r FROM content_nodes WHERE workspace_id = $1`, [p.ws])).rows.map((x) => [x.id, x.r] as const)));
/** The stamps and heads one node holds and the other does not, each in full: what a red says (the assertion's own message cuts them). Empty when they agree. */
export function whatDiffers(of: [string, string], against: [string, string]): string {
  const only = (x: string, y: string) => { const ys = new Set((JSON.parse(y) as unknown[]).map((v) => JSON.stringify(v))); return (JSON.parse(x) as unknown[]).map((v) => JSON.stringify(v)).filter((v) => !ys.has(v)); };
  const parts = (["stamps", "heads"] as const).flatMap((what, i) => [[`${what} only here`, only(of[i]!, against[i]!)], [`${what} only on the other`, only(against[i]!, of[i]!)]] as const).filter(([, l]) => l.length);
  return parts.map(([label, l]) => `\n  ${label} (${l.length}):\n    ${l.join("\n    ")}`).join("");
}

/** The generator's tags as a node shows them (services/tagCatalog.ts: the name each is shown under) and the tag each name the generator writes means there. */
const tagNamesOf = (p: Peer) => onNode(p.node, async () => {
  const shown = (await readTagCatalog(p.owner, p.ws) as Array<{ id: string; name: string; parent_id: string | null }>)
    .filter((t) => t.name.includes("-tag-")).map((t) => ({ id: t.id, name: t.name, parent: t.parent_id })).sort((x, y) => (x.id < y.id ? -1 : 1));
  const written: Record<string, string | null> = {};
  for (const name of ["shared-tag-0", "shared-tag-1", "apart-tag-0", "apart-tag-1", "apart-tag-0 (2)", "apart-tag-1 (2)"]) written[name] = (await tagIdForWrittenName(p.ws, name, { create: false })).id;
  return { shown, written };
});

/**
 * The property of three nodes that wrote at random (stampedSawThreeNodes.integration.test.ts): settled by every pair exchanging, each node holds the same
 * stamps with the same `saw`, the same heads with theirs, the same tag names and parents; one more round and a full resend store nothing.
 */
async function saw(peers: Peers, label: string): Promise<void> {
  // settle: every pair, both ways, until nothing moves
  for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
  // on each node, storing every unit again as it reads changes nothing: the stored form is a function of what is held (helpers/canonicalStore.ts, #2767)
  await assertCanonicalStores(peers, { label });
  // how many units hold an id a foreign key emptied (kept on the stamp), and how many local writes were made over such a unit: printed, so a run shows it tried
  const kept = await Promise.all(peers.map((p) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamps WHERE workspace_id = $1 AND kept_value ? 'text'`, [p.ws])).rows[0]!.n))));
  console.log(`[saw] ${label}: units keeping an emptied id on A, B, C: ${kept.join(", ")}`);
  // tags of a name every node may pick (helpers/stampedBundleWorld.ts `tagShared`) made on two or three nodes apart: one row with more than one creation (issue #2553)
  const madeTwice = await onNode(peers[0]!.node, async () => Number((await q<{ n: string }>(
    `SELECT count(DISTINCT h.row_key)::text AS n FROM sync_stamp_heads h JOIN content_nodes c ON c.id::text = h.row_key
      WHERE h.workspace_id = $1 AND h.table_name = 'content_nodes' AND h.field = '*' AND c.title LIKE 'shared-tag-%'`, [peers[0]!.ws])).rows[0]!.n));
  console.log(`[saw] ${label}: tags of one name made apart on more than one node: ${madeTwice}`);
  // the names the tags are shown under and the tag each written name means: the same on all three (issue #2562)
  const names = await Promise.all(peers.map(tagNamesOf));
  console.log(`[saw] ${label}: tags shown under a clash name: ${names[0]!.shown.filter((t) => / \(\d+\)$/.test(t.name)).length}`);
  expect(names[1], `${label}: the tag names on B against A`).toEqual(names[0]);
  expect(names[2], `${label}: the tag names on C against A`).toEqual(names[0]);
  const saws = await Promise.all(peers.map(sawsOf));
  expect(saws[1], `${label}: B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
  expect(saws[2], `${label}: C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
  // the notes all three hold (a note of a space only the friend is in stays on A): the same parent shown and named on each
  const parents = await Promise.all(peers.map(parentsOf));
  const common = [...parents[0]!.keys()].filter((id) => parents.every((m) => m.has(id))).sort();
  for (const [i, name] of [[1, "B"], [2, "C"]] as const)
    expect(common.map((id) => `${id} ${parents[i]!.get(id)}`), `${label}: the parents on ${name} against A`).toEqual(common.map((id) => `${id} ${parents[0]!.get(id)}`));
  for (const x of peers) for (const y of peers) if (x !== y) {
    const again = await exchange(x, y);
    expect({ stored: again.stored, created: again.created, removed: again.removed }, `${label}: ${x.name} to ${y.name}, one more round`).toEqual({ stored: 0, created: 0, removed: 0 });
    const before = await sawsOf(y);
    const all = await resendAll(x, y);
    expect({ created: all.created, removed: all.removed }, `${label}: ${x.name} to ${y.name}, everything again`).toEqual({ created: 0, removed: 0 });
    expect(await sawsOf(y), `${label}: ${x.name} to ${y.name}, everything again`).toEqual(before);
  }
}

export const CHECKS: Record<string, (peers: Peers, label: string) => Promise<void>> = { saw };
