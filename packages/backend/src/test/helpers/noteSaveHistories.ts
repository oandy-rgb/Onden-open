// Random histories of one note on three nodes, with an answer of their own to "should a person be asked?" (docs/architecture/proposals/
// save-on-a-conflict-view-2026-12-25.md §3 and §8). Each step is one node saving over the text it shows (also a conflict view), or one node sending to
// another; at the end all have heard everything. The answer is worked out from what each save changed and what it showed then, never from the product's
// records, so a record that is wrong cannot also pass here. The seed alone decides the history: a red one replays.
// The caller mocks the merge switches on (the module mocks have to stand in the test file).
import { RealNode } from "./distSim/realNode.js";
import { makeRng } from "./distSim/rng.js";
import { loaded, mergeWorld, on, saidOn, views, exchangeAll } from "./noteMergeWorld.js";
import { exchange, type Peer } from "./stampedBundleWorld.js";
import { readUnit } from "../../spine/stampedMerge/index.js";

/** `add`: words put before or after a paragraph, or a new paragraph. `mixed`: also a word somebody typed replaced by another, and a paragraph deleted. */
export type Writing = "add" | "mixed";
export type HistoryShape = { seed: number; steps: number; writing: Writing };

export type HistoryResult = {
  /** The view's kind at the end (the same on every node unless `differ`). */
  kind: string;
  /** Whether two versions of one paragraph, neither made having seen the other, are left with different texts. */
  shouldAsk: boolean;
  /** Latest versions that are not shown and that nothing offers. */
  hidden: string[];
  /** Paragraphs that stand twice in a node's text. */
  duplicated: string[];
  /** The nodes do not show the same thing. */
  differ: boolean;
  /** What was done, in order. */
  steps: string[];
};

/** What one save did to one paragraph (`text` null: deleted), and every change of that paragraph it had seen. */
type Change = { paragraph: string; text: string | null; seen: ReadonlySet<Change> };

/** A paragraph is known by the two words it began with, which no write here removes. */
const anchorsOf = (text: string): string[] => text.match(/(?:First|Second|Third|Fourth) paragraph\.|new\d+ block\./g) ?? [];
const paragraphsOf = (text: string): string[] => text.trimEnd().split(/\n\n+/);

export async function runSaveHistory(open: RealNode[], { seed, steps, writing }: HistoryShape): Promise<HistoryResult> {
  const rng = makeRng(seed);
  const { peers, id } = await mergeWorld(open, 3);
  const done: string[] = [];
  const changes: Change[] = [];
  /** The change that made a paragraph's text. The texts the note began with are the base: no change. */
  const madeBy = new Map<string, Change>();
  let words = 0;

  for (let step = 0; step < steps; step++) {
    const p = rng.pick(peers);
    if (!rng.chance(0.55)) {
      const to = rng.pick(peers.filter((x) => x !== p));
      await exchange(p, to);
      done.push(`${p.name} → ${to.name}`);
      continue;
    }
    const base = await loaded(p, id);
    const parts = paragraphsOf(base);
    const word = `w${++words}x`;
    const at = rng.int(parts.length);
    const target = parts[at]!;
    const typed = target.match(/w\d+x/g) ?? [];
    const roll = rng.next();
    let was: string | null = target;
    let now: string | null;
    if (writing === "mixed" && roll < 0.12 && parts.length > 1) {
      now = null;
      parts.splice(at, 1);
    } else if (writing === "mixed" && roll < 0.4 && typed.length) {
      now = parts[at] = target.replace(rng.pick(typed), word);
    } else if (rng.chance(0.15)) {
      was = null;
      now = `new${words} block. ${word}`;
      parts.splice(at + 1, 0, now);
    } else {
      now = parts[at] = rng.chance(0.5) ? `${word} ${target}` : `${target} ${word}`;
    }
    await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: `${parts.join("\n\n")}\n`, base_markdown: base }));
    done.push(`${p.name}: ${was === null ? "add" : now === null ? "delete" : "edit"} ${JSON.stringify(now ?? was)}`);
    const paragraph = anchorsOf(now ?? was!)[0]!;
    const under = was === null ? undefined : madeBy.get(was);
    const change: Change = { paragraph, text: now, seen: new Set(under ? [under, ...under.seen] : []) };
    changes.push(change);
    if (now !== null) madeBy.set(now, change);
  }
  await exchangeAll(peers);

  const seen = await views(peers, id);
  const { text, kind } = seen[0]!;
  const asks = kind === "conflict" || kind === "needs-decision";
  const offered = [text, await saidOn(peers[0]!, id), ...await headsOf(peers[0]!, id)].join("\n");
  const shown = new Set(paragraphsOf(text));
  const superseded = new Set(changes.flatMap((c) => [...c.seen]));
  const latest = changes.filter((c) => !superseded.has(c));
  const byParagraph = new Map<string, Change[]>();
  for (const c of latest) byParagraph.set(c.paragraph, [...(byParagraph.get(c.paragraph) ?? []), c]);
  const shouldAsk = [...byParagraph.values()].some((all) => new Set(all.map((c) => c.text)).size > 1);
  const hidden: string[] = [];
  for (const [paragraph, all] of byParagraph) {
    for (const { text: last } of all) {
      if (asks) {
        if (last !== null && !offered.includes(last)) hidden.push(last);
      } else if (last !== null ? !shown.has(last) : all.every((c) => c.text === null) && anchorsOf(text).includes(paragraph)) {
        // a view that asks for nothing shows every latest version, also one of two that nobody was asked about
        hidden.push(last ?? `deleted: ${paragraph}`);
      }
    }
  }
  const duplicated = new Set<string>();
  for (const view of seen) {
    const anchors = anchorsOf(view.text);
    for (const [i, a] of anchors.entries()) if (anchors.indexOf(a) !== i) duplicated.add(a);
  }
  return { kind, shouldAsk, hidden: [...new Set(hidden)], duplicated: [...duplicated], differ: seen.some((v) => v.text !== text || v.kind !== kind), steps: done };
}

/** The texts of the note's heads on this node: what a view that asks for a decision offers. */
const headsOf = (p: Peer, id: string) => on(p, async () =>
  (await readUnit(p.ws, { table: "content_nodes", row: id, field: "body" }))!.map((c) => c.value as string));
