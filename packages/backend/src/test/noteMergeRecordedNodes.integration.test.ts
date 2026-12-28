// The moves an editor recorded, read by the merge of a save and by the view of two devices' versions (services/noteMerge movesOfSave and withMoves,
// services/bodyLineage.ts movesBetween): a dragged section takes along what the other wrote at its end, which its text alone does not tell.
// realPostgresAlso: the history is read by a recursive query
import { afterEach, describe, expect, it } from "vitest";
import { movableBlockAt } from "@onden/markdown/movable-blocks";
import { q } from "../db.js";
import { movesBetween } from "../services/bodyLineage.js";
import { sha256Hex } from "../utils.js";
import { readHave } from "../spine/stampedBundle.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchangeAll, loaded, mergeWorld, on, savedFrom, views } from "./helpers/noteMergeWorld.js";
import type { Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const TWO = "# Two\n\nThe only line of two.", THREE = "# Three\n\nThree begins here.\n\nThree ends here.";
const BASE = `# One\n\n${TWO}\n\n${THREE}\n`, DRAGGED = `# One\n\n${THREE}\n\n${TWO}\n`;
const ADDED = "Written at the end of two.";
const addAtEnd = (text: string) => text.replace(TWO, `${TWO}\n\n${ADDED}`);
const ALONG = addAtEnd(DRAGGED), LEFT = `# One\n\n${ADDED}\n\n${THREE}\n\n${TWO}\n`;

/** The section `# Two` dragged to the end by `p`, as the editor sends it. */
async function dragTwo(p: Peer, id: string, recorded = true) {
  const at = BASE.indexOf(TWO), record = { from: at, len: TWO.length, at: DRAGGED.indexOf(TWO), kind: "section" };
  expect(movableBlockAt(BASE, at)).toMatchObject({ from: at, to: at + TWO.length });
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, {
    markdown: DRAGGED, base_markdown: BASE, ...(recorded && { body_change: { changes: [], device: "test-device", moves: [record] } }),
  }));
}
async function world(count: number): Promise<{ peers: Peer[]; id: string }> {
  const { peers, id } = await mergeWorld(open, count);
  await savedFrom(peers[0]!, id, () => BASE);
  await exchangeAll(peers);
  return { peers, id };
}

describe.skipIf(!isTestDatabase())("what was dragged is read from the records", () => {
  it("by a save: the sender's own, and those of what the note holds, also when the drag was several saves ago", async () => {
    const { peers, id } = await world(1);
    const [a] = peers as [Peer];
    const save = (markdown: string) => on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: BASE }));
    const again = async () => { const now = await loaded(a, id); await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: BASE, base_markdown: now })); };

    await save(addAtEnd(BASE));
    await dragTwo(a, id);
    expect(await loaded(a, id)).toBe(ALONG);

    await again();
    await dragTwo(a, id);
    await savedFrom(a, id, (t) => t.replace("# One", "# One, edited"));
    await savedFrom(a, id, (t) => t.replace("Three begins here.", "Three begins here and now."));
    await save(addAtEnd(BASE));
    expect(await loaded(a, id)).toBe(ALONG.replace("# One", "# One, edited").replace("begins here.", "begins here and now."));

    // without a record nothing says that the whole section was dragged
    await again();
    await dragTwo(a, id, false);
    await save(addAtEnd(BASE));
    expect(await loaded(a, id)).toBe(LEFT);
  }, 600_000);

  it("of the write that is merged, not of a later one that came to the same text without a drag", async () => {
    const { peers, id } = await world(1);
    const [a] = peers as [Peer];
    await dragTwo(a, id);
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: BASE, base_markdown: DRAGGED }));
    await dragTwo(a, id, false);
    const moves = await on(a, async () => {
      const keys = (await q<{ key: string }>(`SELECT version_key AS key FROM note_versions WHERE note_id = $1 AND unit = 'body' AND content_hash = $2 ORDER BY clock_wall, clock_counter`,
        [id, sha256Hex(DRAGGED)])).rows.map((r) => r.key.split(":"));
      return Promise.all(keys.map(([, origin, seq]) => movesBetween(id, BASE, { text: DRAGGED, writer: { origin: origin!, seq: Number(seq) } })));
    });
    expect(moves).toMatchObject([[{ from: BASE.indexOf(TWO), len: TWO.length, kind: "section" }], []]);
  }, 600_000);

  it("by the view of two devices, the same on both, whichever text the heads name", async () => {
    for (const twice of [false, true]) {
      const { peers, id } = await world(2);
      const [a, b] = peers as [Peer, Peer];
      await dragTwo(a, id);
      if (twice) await savedFrom(a, id, (t) => t.replace("Three ends here.", "Three ends here, by A.")); // the heads name two texts: the history says which they share
      await savedFrom(b, id, addAtEnd);
      await exchangeAll(peers);
      const want = { text: twice ? ALONG.replace("ends here.", "ends here, by A.") : ALONG, kind: "merged" };
      expect(await views(peers, id), `twice: ${twice}`).toEqual([want, want]);
    }
  }, 600_000);

  it("the history comes after the texts: the same view once it is in, and nothing typed on the way is lost", async () => {
    const { peers, id } = await world(2);
    const [a, b] = peers as [Peer, Peer];
    for (let i = 0; i < 3; i++) await on(a, () => a.call("POST", "/api/nodes", { title: `Other ${i}`, markdown: "x", space_id: a.space }));
    await dragTwo(a, id);
    await savedFrom(b, id, addAtEnd);
    const have = await on(b, () => readHave(b.ws));
    const bundle = JSON.parse(JSON.stringify(await on(a, () => readChangeBundle(a.owner, a.ws, have, { realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
    class Cut extends Error {}
    await on(b, () => receiveChangeBundle(b.ws, bundle, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => { throw new Cut("cut"); } }))
      .catch((e) => { if (!(e instanceof Cut)) throw e; });
    await on(b, () => resumeChangeBundles({ startup: true }));
    await exchangeAll(peers);
    expect(await views(peers, id)).toEqual([{ text: ALONG, kind: "merged" }, { text: ALONG, kind: "merged" }]);
  }, 600_000);

  // Each device wrote one paragraph, so both show a text that is no version of the note; the drag is made on it. `later`: the drag's writer had typed there first.
  it.each([false, true])("dragged on the view of two versions: what the other wrote at the section's end goes along (typed first: %s)", async (later) => {
    const { peers, id } = await world(2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("# One", "# One, by A"));
    await savedFrom(b, id, (t) => t.replace("Three ends here.", "Three ends here, by B."));
    await exchangeAll(peers);
    const both = (t: string) => t.replace("# One", "# One, by A").replace("Three ends here.", "Three ends here, by B.");
    expect(await views(peers, id)).toEqual([{ text: both(BASE), kind: "merged" }, { text: both(BASE), kind: "merged" }]);
    const typed = (t: string) => (later ? t.replace("Three begins here.", "Three begins here and now.") : t);
    if (later) await savedFrom(a, id, typed);
    const from = typed(both(BASE)), to = typed(both(DRAGGED));
    expect(await loaded(a, id)).toBe(from);
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, {
      markdown: to, base_markdown: from, body_change: { changes: [], device: "test-device", moves: [{ from: from.indexOf(TWO), len: TWO.length, at: to.indexOf(TWO), kind: "section" }] },
    }));
    await savedFrom(b, id, addAtEnd);
    await exchangeAll(peers);
    const want = { text: typed(both(ALONG)), kind: "merged" };
    expect(await views(peers, id)).toEqual([want, want]);
  }, 600_000);

  it("a drag made on one such view is still known after a save on a later one", async () => {
    const { peers, id } = await world(2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("# One", "# One, by A"));
    await savedFrom(b, id, (t) => t.replace("Three ends here.", "Three ends here, by B."));
    await exchangeAll(peers);
    await savedFrom(b, id, addAtEnd); // before the drag: the later save goes on the newest version, the drag's
    const from = await loaded(a, id), to = DRAGGED.replace("# One", "# One, by A").replace("Three ends here.", "Three ends here, by B.");
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, {
      markdown: to, base_markdown: from, body_change: { changes: [], device: "test-device", moves: [{ from: from.indexOf(TWO), len: TWO.length, at: to.indexOf(TWO), kind: "section" }] },
    }));
    await exchangeAll(peers);
    await savedFrom(a, id, (t) => t.replace("Three begins here.", "Three begins here and now."));
    const text = await loaded(a, id);
    const moves = await on(a, async () => {
      const [, origin, seq] = (await q<{ key: string }>(`SELECT version_key AS key FROM note_versions WHERE note_id = $1 AND unit = 'body' AND content_hash = $2`, [id, sha256Hex(text)])).rows[0]!.key.split(":");
      return movesBetween(id, from, { text, writer: { origin: origin!, seq: Number(seq) } });
    });
    expect(moves).toMatchObject([{ from: from.indexOf(TWO), len: TWO.length, kind: "section" }]);
  }, 600_000);
});
