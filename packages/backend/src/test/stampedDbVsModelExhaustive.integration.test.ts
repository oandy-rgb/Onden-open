// The database against the model after every step (helpers/stampedDbVsModel.ts), over EVERY short history of one note on two nodes rather than random ones:
// each sequence of steps from A or B editing the note's title, setting a value on it (a row that hangs on it), deleting it for good, making it again under
// its id, and A → B or B → A exchanging, up to a length, each on a note of its own that both nodes hold first, and every sequence ends with both exchanges.
// A sequence whose local step the routes would refuse (an edit of a note gone on that node, a remake of one alive there) is no history and is left out,
// worked out from the row's life (life.ts: a delete and a remake each move it one on, an exchange takes the larger). ONDEN_STEPWISE_LENGTH sets the length:
// 2 in every run of the suite, 4 in the weekly scheduled run (package.json test:stepwise:long; .github/workflows/ci.yml scheduled-weekly).
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "vitest";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { Lockstep } from "./helpers/stampedDbVsModel.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const LENGTH = Number(process.env.ONDEN_STEPWISE_LENGTH ?? 2);
type Local = "edit" | "value" | "delete" | "remake";
type Step = { at: 0 | 1; op: Local } | { from: 0 | 1 };
const STEPS: Step[] = [...([0, 1] as const).flatMap((at) => (["edit", "value", "delete", "remake"] as const).map((op) => ({ at, op }))), { from: 0 }, { from: 1 }];
const nameOf = (s: Step) => ("op" in s ? `${"AB"[s.at]} ${s.op}` : `${"AB"[s.from]} → ${"AB"[1 - s.from]}`);

/** Every sequence of up to `length` steps whose local steps the routes take: the note's life on each node (both hold it alive, life 1, at the start). */
function histories(length: number): Step[][] {
  const out: Step[][] = [];
  const grow = (seq: Step[], life: [number, number]) => {
    if (seq.length) out.push(seq);
    if (seq.length === length) return;
    for (const s of STEPS) {
      const next: [number, number] = [life[0], life[1]];
      if ("from" in s) next[1 - s.from] = Math.max(life[0], life[1]);
      else if ((s.op === "remake") === (life[s.at] % 2 === 1)) continue;
      else if (s.op === "delete" || s.op === "remake") next[s.at]++;
      grow([...seq, s], next);
    }
  };
  grow([], [1, 1]);
  return out;
}

describe.skipIf(!isTestDb)(`the database shows what the model shows after every step of every history of one note on two nodes, up to ${LENGTH} steps`, () => {
  it(`every history of up to ${LENGTH} steps (replay one: the red names its steps)`, async () => {
    const peers = await threePeers(open);
    const [a, b] = peers as [Peer, Peer];
    const l = await Lockstep.start(peers);
    const all = histories(LENGTH);
    const started = Date.now();
    let n = 0;
    for (const seq of all) {
      const note = randomUUID(), tag = ++n;
      l.scope.focus = note;
      l.log.length = 0;
      l.log.push(`history ${tag} of ${all.length}: ${seq.map(nameOf).join(", ")}`);
      await l.local(a, () => onNode(a.node, async () => { await a.call("POST", "/api/nodes", { id: note, title: `one note ${tag}`, markdown: "shared", space_id: a.space }); return `A: create "one note ${tag}"`; }));
      await l.exchange(a, b);
      for (const s of seq) {
        if ("from" in s) { await l.exchange(peers[s.from]!, peers[1 - s.from]!); continue; }
        const p = peers[s.at]!, k = l.steps;
        await l.local(p, () => onNode(p.node, async () => {
          if (s.op === "edit") await p.call("PATCH", `/api/nodes/${note}`, { title: `${p.name} title ${tag}.${k}` });
          else if (s.op === "value") await p.call("PUT", `/api/nodes/${note}/attributes/status`, { value: `${p.name} ${k}` });
          else if (s.op === "remake") await p.call("POST", "/api/nodes", { id: note, title: `${p.name} again ${tag}.${k}`, markdown: "again", space_id: p.space });
          else {
            await p.call("DELETE", `/api/nodes/${note}`);
            const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
            await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
          }
          return `${p.name}: ${s.op === "delete" ? "purge" : s.op} "one note ${tag}"`;
        }));
      }
      await l.exchange(a, b);
      await l.exchange(b, a);
    }
    // on each node, storing every unit again as it reads changes nothing (helpers/canonicalStore.ts, #2767)
    await assertCanonicalStores(peers);
    console.log(`[stepwise exhaustive] ${all.length} histories of up to ${LENGTH} steps, ${l.steps} steps checked, in ${Math.round((Date.now() - started) / 1000)} s`);
  }, 14_400_000);
});
