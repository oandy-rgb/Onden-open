// Several nodes that write one note and hear each other one way at a time, in memory: the real stamped-unit merge (writeUnit, mergeUnit)
// and the real view of the heads (shownBodyOf), no database. A node's save is made from the text it shows and ends the versions that were in it (bodySaveModel.ts writeBody).
// A save adds a word, or changes one into a new word. A word typed should stay in the shown text or be offered by a conflict until a save changes it.
import { type Cell, type Stamp, type Unit, covers, mergeUnit, stampKey } from "../../spine/stampedMerge/unit.js";
import { bodyBaseHashOf, shownBodyOf, shownHeadsOf, type BodyResolution } from "../../spine/stampedMerge/body.js";
import { mergeBody } from "../../services/eventLog/index.js";
import { sha256Hex } from "../../utils.js";
import { writeBody } from "./bodySaveModel.js";
import type { Rng } from "./distSim/rng.js";

/** What a node shows of `unit`; `base`: the text the heads name as their base (null when they name none or two). */
export type ViewOfHeads = (unit: Unit, base: string | null) => BodyResolution;
export const byLines: ViewOfHeads = (unit, base) => shownBodyOf(unit, base, (b, incoming, current) => mergeBody(b, incoming, current));

export const NOTE_BASE = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n";

/** `save`: node `save` adds `word` to paragraph `where` (a fraction of those it shows), or with `change` writes it over one of its words. `hear`: `to` takes what `from` holds. */
export type Step =
  | { save: number; where: number; how: "before" | "after" | "own" | { change: number }; word: string }
  | { from: number; to: number };

export function randomSteps(rng: Rng, nodes: number): Step[] {
  return Array.from({ length: 6 * nodes }, (_, i): Step => {
    const at = rng.int(nodes);
    if (rng.chance(0.55)) {
      const where = rng.next();
      const how = rng.chance(0.3) ? { change: rng.next() } : rng.chance(0.7) ? (rng.chance(0.5) ? "before" as const : "after" as const) : "own" as const;
      return { save: at, where, how, word: `${"ABCD"[at]}w${i}x` };
    }
    return { from: at, to: (at + 1 + rng.int(nodes - 1)) % nodes };
  });
}

/** The text the save sends, and the word it wrote over (none when it only added). */
function edit(text: string, { where, how, word }: Extract<Step, { save: number }>): { text: string; over: string | null } {
  const parts = text.trimEnd().split("\n\n");
  const i = Math.floor(where * parts.length);
  let over: string | null = null;
  if (how === "own") parts.splice(i, 0, word);
  else if (typeof how === "string") parts[i] = how === "before" ? `${word} ${parts[i]}` : `${parts[i]} ${word}`;
  else {
    const words = parts[i]!.split(" ");
    const at = Math.floor(how.change * words.length);
    over = words[at]!;
    words[at] = word;
    parts[i] = words.join(" ");
  }
  return { text: parts.join("\n\n") + "\n", over };
}

export type Played = {
  /** Every node's view after all of them heard everything. */
  views: BodyResolution[];
  /** The words saves wrote that no later save changed. */
  typed: string[];
  /** Words of `typed` no node's view holds, in its text or in what it offers. */
  missing: string[];
  /** Words some save was made over without seeing them: its view only offered them (the cases the rule of writeBody is for). */
  offeredToASave: string[];
  /** The most versions any node held at once. */
  mostHeads: number;
  /** Where "seeing a write is seeing what it saw" or "no write saw itself" did not hold. */
  premises: string[];
  /** Every node's heads at the end. */
  units: Unit[];
};

const offeredBy = (r: BodyResolution): string => ("offered" in r ? r.offered.map((c: Cell) => c.value as string).join("\n") : "");
const holds = (r: BodyResolution, word: string) => r.text.includes(word) || offeredBy(r).includes(word);

export function play(steps: readonly Step[], nodes: number, view: ViewOfHeads = byLines): Played {
  const stamp = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: null, device: null });
  const start: Cell = { stamp: stamp("x", 1, 0), saw: {}, deleted: false, value: NOTE_BASE };
  const units: Unit[] = Array.from({ length: nodes }, () => [start]);
  // every text a node can name as a base. A node always holds the base of a head it heard, so one table stands for each node's own.
  const texts = new Map<string, string>([[sha256Hex(NOTE_BASE), NOTE_BASE]]);
  const shown = (unit: Unit) => {
    const hash = bodyBaseHashOf(shownHeadsOf(unit));
    return view(unit, hash === null ? null : texts.get(hash) ?? null);
  };
  const written: string[] = [];
  const changed = new Set<string>();
  // each node numbers its own writes without gaps, as a device does: a `saw` one too high then hides a write
  const seqs = new Array<number>(nodes).fill(0);
  const offeredToASave: string[] = [];
  let mostHeads = 1;
  // what a write had seen, followed from write to write as sets: "no write saw itself" is checked of every write (`sawTrans`, formal/lean Join.lean, does not
  // hold as worded once a kept version is written again under a new name; README 「一次存檔結束哪些版本」)
  const premises: string[] = [];
  const hear = (from: number, to: number) => { units[to] = mergeUnit(units[to], units[from]!).unit; mostHeads = Math.max(mostHeads, units[to]!.length); };
  steps.forEach((step, i) => {
    if (!("save" in step)) return hear(step.from, step.to);
    const before = shown(units[step.save]!);
    offeredToASave.push(...written.filter((w) => !before.text.includes(w) && offeredBy(before).includes(w)));
    const { text, over } = edit(before.text, step);
    if (over !== null) changed.add(over);
    texts.set(sha256Hex(before.text), before.text);
    texts.set(sha256Hex(text), text);
    const own = stamp(`n${step.save}`, ++seqs[step.save]!, i + 1);
    units[step.save] = writeBody(units[step.save]!, own, text, { base: sha256Hex(before.text) }, before, () => ++seqs[step.save]!);
    mostHeads = Math.max(mostHeads, units[step.save]!.length);
    const write = units[step.save]!.find((c) => stampKey(c.stamp) === stampKey(own))!;
    if (covers(write, write)) premises.push(`step ${i}: a write saw itself`);
    written.push(step.word);
  });
  for (let pass = 0; pass < 2; pass++) for (let from = 0; from < nodes; from++) for (let to = 0; to < nodes; to++) if (from !== to) hear(from, to);
  const views = units.map(shown);
  const typed = written.filter((w) => !changed.has(w));
  const missing = typed.filter((w) => !holds(views[0]!, w));
  return { views, typed, missing, offeredToASave, mostHeads, premises, units };
}
