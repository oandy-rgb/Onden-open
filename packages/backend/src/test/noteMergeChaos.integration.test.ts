// The paragraph merge switched ON under an unkind run (eg-walker-step3-2026-12-24, what must hold before the switch): two to four nodes, saves made from a
// fresh or a stale text, paragraphs deleted, bundles heard in any order, sent twice, and killed half way. After they have all heard everything:
//   the same text and the same kind of view everywhere; no typed word twice; every text ever sent is in history (a version, or the edit of one);
//   in a view that asks for no decision (`merged`, `single`), no typed word is missing unless a conflict said so, and no deleted paragraph is back;
//   in a view that asks for one (`conflict`, `needs-decision`), a typed word not shown is in one of the heads it offers, or a conflict said it.
// A "person" here never saves over a view that asks for a decision: that save IS the decision, and drops what it leaves out.
// Each node is a database of its own. Replay a red run: NOTE_CHAOS_SEED=<n>.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { sha256Hex } from "../utils.js";
import { applyBodyEditOps, type BodyEditOp } from "../spine/bodyEditOps.js";
import { readHave } from "../spine/stampedBundle.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readUnit } from "../spine/stampedMerge/index.js";
import { receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedFrom } from "./helpers/propsConfig.js";
import { exchange, manyPeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Paragraphs only ever deleted, never edited: none of them may come back. */
const DOOMED = ["Old list.", "Old plan.", "Old link."];
const BASE = `First paragraph.\n\n${DOOMED[0]}\n\nSecond paragraph.\n\n${DOOMED[1]}\n\nThird paragraph.\n\n${DOOMED[2]}\n\nFourth paragraph.\n`;
/** The paragraphs that are edited, each kept recognisable by its words: a word is only ever added before or after them. */
const EDITED = ["First paragraph.", "Second paragraph.", "Third paragraph.", "Fourth paragraph."];
const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const loaded = async (p: Peer, id: string): Promise<string> => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
const kindOn = (p: Peer, id: string) => on(p, async () => (await q<{ kind: string }>(`SELECT kind FROM note_shown_bodies WHERE node_id = $1`, [id])).rows[0]?.kind ?? "single");

const asks = (kind: string) => kind === "conflict" || kind === "needs-decision";
/** The texts of the note's heads on this node: what a view that asks for a decision offers. */
const headsOn = (p: Peer, id: string) => on(p, async () =>
  (await readUnit(p.ws, { table: "content_nodes", row: id, field: "body" }))!.map((c) => c.value as string));

class Killed extends Error {}
/** `from`'s changes to `to`: as usual, the same bundle twice, or cut after its first piece and taken up again as a restarted process does. */
async function send(from: Peer, to: Peer, how: "once" | "twice" | "killed"): Promise<void> {
  if (how === "once") return void await exchange(from, to);
  const have = await on(to, () => readHave(to.ws));
  const pages = JSON.parse(JSON.stringify(await on(from, () => readChangeBundle(from.owner, from.ws, have, { realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
  if (how === "twice") {
    for (let i = 0; i < 2; i++) await on(to, () => receiveChangeBundle(to.ws, structuredClone(pages)));
    return;
  }
  await on(to, () => receiveChangeBundle(to.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => { throw new Killed("cut"); } }))
    .catch((e) => { if (!(e instanceof Killed)) throw e; });
  await on(to, () => resumeChangeBundles({ startup: true }));
}

/** Every text this node can give back for the note: each version, and each edit of the log applied to the version it was made on. */
async function textsKept(p: Peer, id: string): Promise<Set<string>> {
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

describe.skipIf(!isTestDatabase())("the paragraph merge switched on, under stale saves, deletes, resends and kills", () => {
  it("two to four nodes: one text everywhere, nothing twice, nothing lost silently, nothing deleted comes back", async () => {
    const seed = seedFrom("NOTE_CHAOS_SEED");
    const tally = { rounds: 0, clean: 0, saves: 0, stale: 0, deletes: 0, twice: 0, killed: 0, unsaved: 0 };
    // the last three rounds write apart: nobody hears anything until the writing is over, each node writes in a paragraph of its own, no save is stale,
    // and only the first deletes (and it adds no paragraph: a delete beside an insert can leave the pairing unable to answer). Those must end merged, so what is asserted of a clean view is asserted in every run.
    for (const [round, count] of [2, 3, 4, 2, 3, 4].entries()) {
      const apart = round >= 3;
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + round);
      const where = `NOTE_CHAOS_SEED=${seed} round ${round} (${count} nodes)`;
      const peers = await manyPeers(open, count);
      const [a] = peers as unknown as [Peer];
      const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
      const id = made.id ?? made.node!.id;
      for (const p of peers.slice(1)) await exchange(a, p);

      const typed: string[] = [], sent: Array<{ text: string; base: string; by: Peer }> = [], deleted = new Set<string>();
      const save = async (p: Peer, from: string, to: string, word: string) => {
        const base = await loaded(p, id), text = base.replace(from, to);
        await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
        sent.push({ text, base, by: p });
        typed.push(word);
        tally.saves++;
      };
      // Once in every run, what the draw may leave out: a save from a stale text that deletes a paragraph, a bundle sent twice and one cut half way.
      if (round === 0) {
        const b = peers[1]!;
        const old = await loaded(a, id);
        for (const [next, word] of [[old.replace("First paragraph.", "First paragraph. Pre1x"), "Pre1x"], [old.replace(`${DOOMED[0]}\n\n`, ""), null]] as const) {
          await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: next, base_markdown: old }));
          sent.push({ text: next, base: old, by: a });
          if (word) typed.push(word);
          tally.saves++;
        }
        deleted.add(DOOMED[0]!);
        tally.stale++;
        tally.deletes++;
        await send(a, b, "twice");
        tally.twice++;
        await save(a, "Second paragraph.", "Second paragraph. Pre2x", "Pre2x");
        await send(a, b, "killed");
        tally.killed++;
      }
      /** A text an editor on that node still holds, older than what the node has by the time it is saved. */
      const held = new Map<Peer, string>();
      for (let step = 0; step < 7 * count; step++) {
        const p = rng.pick(peers);
        const roll = apart ? rng.next() * 0.55 : rng.next();
        if (roll < 0.12) held.set(p, await loaded(p, id));
        else if (roll < 0.55) {
          if (asks(await kindOn(p, id))) continue;
          const stale = !apart && rng.chance(0.4) ? held.get(p) : undefined;
          const base = stale ?? await loaded(p, id);
          const parts = base.trimEnd().split("\n\n");
          const doomed = parts.filter((t) => DOOMED.includes(t));
          let next: string[];
          let word: string | null = null;
          if (doomed.length && rng.chance(0.2) && (!apart || p === a)) {
            const gone = rng.pick(doomed);
            next = parts.filter((t) => t !== gone);
            deleted.add(gone);
            tally.deletes++;
          } else {
            word = `${p.name}w${step}x`;
            const mine = EDITED[peers.indexOf(p)]!;
            const i = rng.pick(parts.map((t, at) => [t, at] as const).filter(([t]) => (apart ? t.includes(mine) : !DOOMED.includes(t))))[1];
            next = [...parts];
            if (rng.chance(0.7) || (apart && p === a)) next[i] = rng.chance(0.5) ? `${word} ${next[i]}` : `${next[i]} ${word}`;
            else next.splice(i, 0, word);
          }
          const text = `${next.join("\n\n")}\n`;
          await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base }));
          if (word) typed.push(word);
          sent.push({ text, base, by: p });
          tally.saves++;
          if (stale !== undefined) { tally.stale++; held.delete(p); }
        } else {
          const to = rng.pick(peers.filter((x) => x !== p));
          const how = rng.chance(0.15) ? "killed" : rng.chance(0.18) ? "twice" : "once";
          if (how !== "once") tally[how]++;
          await send(p, to, how);
        }
      }
      if (apart) for (let step = 0; step < 4 * count; step++) {
        const from = rng.pick(peers), to = rng.pick(peers.filter((x) => x !== from));
        const how = rng.chance(0.2) ? "killed" : rng.chance(0.25) ? "twice" : "once";
        if (how !== "once") tally[how]++;
        await send(from, to, how);
      }
      for (let pass = 0; pass < 2; pass++) for (const from of peers) for (const to of peers) if (from !== to) await send(from, to, "once");

      const seen = await Promise.all(peers.map(async (p) => ({ text: await loaded(p, id), kind: await kindOn(p, id) })));
      for (const view of seen) expect(view, where).toEqual(seen[0]);
      const { text, kind } = seen[0]!;
      tally.rounds++;
      for (const word of typed) expect(text.split(word).length, `${where}: ${word} twice\n${text}`).toBeLessThanOrEqual(2);
      for (const p of peers) {
        const kept = await textsKept(p, id);
        for (const s of sent) {
          if (kept.has(s.text)) continue;
          // the one save that stores nothing: a stale one whose whole change the node's text already held. Its sent text is what PR #3228 keeps.
          const added = typed.filter((w) => s.text.includes(w) && !s.base.includes(w));
          expect([...kept].some((t) => added.every((w) => t.includes(w)) && t !== s.base), `${where}: a sent text is in no version of ${p.name}\n${s.text}`).toBe(true);
          tally.unsaved++;
        }
      }
      if (apart) expect(kind, `${where}\n${text}`).toBe("merged");
      const said = (await Promise.all(peers.map((p) => on(p, async () => JSON.stringify((await q(`SELECT payload FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id = $1`, [id])).rows))))).join("");
      const offered = asks(kind) ? (await headsOn(a, id)).join("\n") : "";
      expect(typed.filter((w) => !text.includes(w) && !said.includes(w) && !offered.includes(w)), `${where}: gone without a word said\n${text}`).toEqual([]);
      if (asks(kind)) continue;
      tally.clean++;
      expect([...deleted].filter((gone) => text.includes(gone)), `${where}: a deleted paragraph is back\n${text}`).toEqual([]);
    }
    console.log(`[note-chaos] NOTE_CHAOS_SEED=${seed} ${JSON.stringify(tally)}`);
    for (const k of ["clean", "stale", "deletes", "twice", "killed"] as const) expect(tally[k], `NOTE_CHAOS_SEED=${seed}: no ${k} in this run`).toBeGreaterThan(0);
  }, 900_000);
});
