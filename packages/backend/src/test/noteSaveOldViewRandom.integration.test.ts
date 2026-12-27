// Random histories of one note on three or four devices: editors that keep standing on what they saved (a window left open), windows opened later, saves
// while offline, exchanges in any order. Held after every device has heard every other: each word a person typed is on screen, in a version still offered,
// in a conflict a save left for the inbox (BODY_CONFLICT: a paragraph removed in a window that never saw a word typed into it), or gone because a person
// removed the paragraph holding it. Each run also reports how many devices end up asking (a version beside the shown one), the
// count a change to when a save names its base (services/bodyLineage.ts mayNameBase) is measured by.
// OLDVIEW_SEED=<n> replays one run of histories; OLDVIEW_RUNS=<n> runs that many (default 200 in the daily run and 40 in the others, about 12 seconds each; in
// groups of GROUP on one set of devices).
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { exchangeAll, kindOn, loaded, on } from "./helpers/noteMergeWorld.js";
import { dailyOr, seedFrom } from "./helpers/propsConfig.js";
import { exchange, manyPeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const rngOf = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const RUNS = Number(process.env.OLDVIEW_RUNS ?? "") || dailyOr(200, 40);
const GROUP = 25;
const STEPS = 10;
const FIRST = "P1.\n\nP2.\n\nP3.\n\nP4.\n";
const TOK = /\bw\d+n\d+x\b/g;

const paras = (text: string) => text.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p !== "");
const save = (p: Peer, id: string, base: string, markdown: string) => on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: base }));

/** One person's edit of the text their window stands on: a word at the end of a paragraph, a new paragraph, or a paragraph removed (its words with it). */
function edit(text: string, word: string, r: () => number): { text: string; removed: string[] } {
  const p = paras(text);
  const i = Math.floor(r() * p.length), roll = r();
  if (roll < 0.15 && p.length > 2) return { text: p.filter((_, k) => k !== i).join("\n\n") + "\n", removed: p[i]!.match(TOK) ?? [] };
  if (roll < 0.45) p.splice(i + 1, 0, `${word} 新的一段`);
  else p[i] = `${p[i]} ${word}`;
  return { text: p.join("\n\n") + "\n", removed: [] };
}

/** What a person can get at on this device: the shown text, and while the note asks, the versions beside it; apart, what the inbox offers back. */
async function reachable(p: Peer, id: string): Promise<{ offered: string; inbox: string; asks: boolean }> {
  const shown = await loaded(p, id), kind = await kindOn(p, id);
  const versions = (await on(p, () => q<{ v: string }>(`SELECT value AS v FROM sync_stamp_heads WHERE row_key = $1 AND field = 'body' AND value IS NOT NULL`, [id]))).rows.map((r) => r.v);
  const inbox = (await on(p, () => q<{ t: string }>(`SELECT payload::text AS t FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id::text = $1`, [id]))).rows.map((r) => r.t);
  return { offered: [shown, ...(kind === "merged" ? [] : versions)].join("\n"), inbox: inbox.join("\n"), asks: kind !== "merged" && kind !== "single" };
}

async function oneHistory(peers: Peer[], seed: number): Promise<{ lost: string[]; inInbox: number; asking: number; trace: string[] }> {
  const r = rngOf(seed);
  const [a] = peers as [Peer];
  const { id } = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: FIRST, space_id: a.space })) as { id: string };
  for (const p of peers.slice(1)) await exchange(a, p);
  const windows = peers.map(() => [FIRST]);
  const typed = new Set<string>(), removed = new Set<string>(), trace: string[] = [];
  let n = 0;
  for (let step = 0; step < STEPS; step++) {
    const d = Math.floor(r() * peers.length), roll = r();
    if (roll < 0.55) {
      const mine = windows[d]!, w = r() < 0.7 ? mine.length - 1 : Math.floor(r() * mine.length);
      const word = `w${d}n${n++}x`, next = edit(mine[w]!, word, r);
      await save(peers[d]!, id, mine[w]!, next.text);
      if (next.text.includes(word)) typed.add(word);
      for (const gone of next.removed) removed.add(gone);
      mine[w] = next.text;
      trace.push(`${d} saves window ${w}${next.removed.length ? " (removes a paragraph)" : ""}`);
    } else if (roll < 0.7) {
      const mine = windows[d]!;
      mine.push(await loaded(peers[d]!, id));
      if (mine.length > 3) mine.shift();
      trace.push(`${d} opens a window`);
    } else {
      const e = (d + 1 + Math.floor(r() * (peers.length - 1))) % peers.length;
      await exchange(peers[d]!, peers[e]!);
      trace.push(`${d} -> ${e}`);
    }
  }
  await exchangeAll(peers);
  const lost: string[] = [], seen = await Promise.all(peers.map((p) => reachable(p, id)));
  const inbox = seen.map((s) => s.inbox).join("\n");
  let inInbox = 0;
  for (const [k, { offered }] of seen.entries()) {
    for (const word of typed) {
      if (removed.has(word) || offered.includes(word)) continue;
      if (inbox.includes(word)) inInbox++;
      else lost.push(`${word} on device ${k}`);
    }
  }
  return { lost, inInbox, asking: seen.filter((s) => s.asks).length, trace };
}

describe.skipIf(!isTestDatabase())("random histories of windows left open on three or four devices", () => {
  const base = seedFrom("OLDVIEW_SEED");
  it.each([3, 4])("no word typed goes missing on %i devices", async (devices) => {
    const runs = Math.ceil(RUNS / 2), report = { devices, base, runs, asking: 0, notesAsking: 0, inInbox: 0, lost: [] as unknown[] };
    for (let start = 0; start < runs; start += GROUP) {
      const peers = await manyPeers(open, devices);
      for (let i = start; i < Math.min(runs, start + GROUP); i++) {
        const seed = base + devices * 100_000 + i;
        const { lost, inInbox, asking, trace } = await oneHistory(peers, seed);
        report.asking += asking;
        report.inInbox += inInbox;
        if (asking > 0) report.notesAsking++;
        if (lost.length > 0) report.lost.push({ seed, lost, trace });
      }
      for (const n of open.splice(0)) await n.close().catch(() => undefined);
    }
    console.log(JSON.stringify(report));
    expect(report.lost).toEqual([]);
  }, 7_200_000);
});
