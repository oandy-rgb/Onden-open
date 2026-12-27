// What the three merges of a note's heads do with random histories: by lines (now), rule 5 (paragraphs) and rule 6 (paragraphs and one side's
// moves). The generator knows what each writer did, so every answer is judged against that, not against the merge's own idea of a paragraph.
// Run from packages/backend: npx tsx scripts/measure-paragraph-merge-rules.mts [histories per cell] [seed ...]
import { makeRng, type Rng } from "../src/test/helpers/distSim/rng.js";
import { mergeBody, type BodyMerge } from "../src/services/eventLog/index.js";
import { mergeHeadsByParagraphs } from "../src/services/noteMerge/index.js";

// ---- the notes ---------------------------------------------------------------------------------------------------------------------------------

type Sentence = { lead: string; word: string };
type Block = { id: number; kind: "head" | "prose" | "task" | "item"; lead: string; said: Sentence[]; done: boolean };
type Data = "natural" | "chaotic" | "short";
const DATA: readonly Data[] = ["natural", "chaotic", "short"];

const LEADS = ["今天開會討論的是", "記得要先完成", "老師上課提到", "下週以前要交", "這次作業的重點是", "我覺得可以改成", "圖書館借到了", "晚上一起去看"];
const ITEM_LEADS = ["上台報告：", "記得問老師", "要買", "寄信給", "複習"];

/** One author of a history: words are two characters nobody else types (CJK extension A, which no lead uses). */
function makeWords() {
  let n = 0;
  return () => String.fromCodePoint(0x3400 + 2 * n, 0x3400 + 2 * n++ + 1);
}

function makeBlock(rng: Rng, word: () => string, id: number, data: Data): Block {
  // short lines of one pattern: all that tells two of them apart is the word
  if (data === "short") return { id, kind: "task", lead: ITEM_LEADS[2]!, done: false, said: [{ lead: "", word: word() }] };
  const kind = rng.pick(["prose", "prose", "prose", "task", "task", "item", "head"] as const);
  const lead = kind === "task" || kind === "item" ? rng.pick(ITEM_LEADS) : "";
  const count = kind === "prose" ? 1 + rng.int(4) : 1;
  return { id, kind, lead, done: false, said: Array.from({ length: count }, () => ({ lead: kind === "prose" ? rng.pick(LEADS) : "", word: word() })) };
}

const lineOf = (b: Block): string => {
  const words = b.said.map((s) => s.lead + s.word);
  if (b.kind === "head") return `## ${words.join("")}`;
  if (b.kind === "task") return `- [${b.done ? "x" : " "}] ${b.lead}${words.join("")}`;
  if (b.kind === "item") return `- ${b.lead}${words.join("")}`;
  return words.map((w) => `${w}。`).join("");
};
const isList = (b: Block) => b.kind === "task" || b.kind === "item";
const render = (note: readonly Block[]) => note.map((b, i) => lineOf(b) + (i === note.length - 1 ? "\n" : isList(b) && isList(note[i + 1]!) ? "\n" : "\n\n")).join("");
const clone = (note: readonly Block[]): Block[] => note.map((b) => ({ ...b, said: b.said.map((s) => ({ ...s })) }));

type Op = "add-sentence" | "change-word" | "add-block" | "delete" | "tick" | "move" | "split" | "join" | "copy";
const OPS: Record<Data, Array<[Op, number]>> = {
  natural: [["add-sentence", 26], ["change-word", 22], ["add-block", 20], ["delete", 11], ["tick", 8], ["move", 8], ["split", 2], ["join", 2], ["copy", 1]],
  short: [["change-word", 36], ["add-block", 20], ["delete", 24], ["tick", 10], ["move", 10]],
  chaotic: [["add-sentence", 14], ["change-word", 16], ["add-block", 12], ["delete", 18], ["tick", 4], ["move", 18], ["split", 7], ["join", 8], ["copy", 3]],
};

function pickOp(rng: Rng, data: Data): Op {
  const total = OPS[data].reduce((n, [, w]) => n + w, 0);
  let at = rng.int(total);
  for (const [op, w] of OPS[data]) if ((at -= w) < 0) return op;
  return "add-sentence";
}

/** What one writer did: their note, and which blocks of the base they moved, joined or split, or copied (the texts alone do not say). */
type Writer = { note: Block[]; moved: Set<number>; cut: Set<number>; copies: Set<number> };

function write(rng: Rng, data: Data, base: readonly Block[], word: () => string, newId: () => number): Writer {
  const note = clone(base), moved = new Set<number>(), cut = new Set<number>(), copies = new Set<number>();
  const steps = data !== "chaotic" ? 1 + (rng.chance(0.3) ? 1 : 0) + (rng.chance(0.1) ? 1 : 0) : 2 + rng.int(4);
  for (let step = 0; step < steps; step++) {
    const at = rng.int(note.length || 1), b = note[at];
    let op = pickOp(rng, data);
    if (!b) op = "add-block";
    if (op === "add-block") note.splice(rng.int(note.length + 1), 0, makeBlock(rng, word, newId(), data));
    else if (!b) continue;
    else if (op === "add-sentence") {
      if (b.kind === "prose") b.said.splice(rng.int(b.said.length + 1), 0, { lead: rng.pick(LEADS), word: word() });
      else b.said.push({ lead: "和", word: word() });
    } else if (op === "change-word") rng.pick(b.said).word = word();
    else if (op === "delete") note.splice(at, 1);
    else if (op === "tick") {
      if (b.kind === "task") b.done = !b.done;
      else b.said.push({ lead: "和", word: word() });
    } else if (op === "move") {
      note.splice(at, 1);
      let to = rng.int(note.length + 1);
      if (to === at) to = (to + 1) % (note.length + 1);
      note.splice(to, 0, b);
      if (to !== at) moved.add(b.id);
    } else if (op === "split" && b.kind === "prose" && b.said.length > 1) {
      const k = 1 + rng.int(b.said.length - 1);
      note.splice(at + 1, 0, { ...b, id: newId(), said: b.said.splice(k) });
      cut.add(b.id);
    } else if (op === "join" && b.kind === "prose" && note[at + 1]?.kind === "prose") {
      const [next] = note.splice(at + 1, 1);
      b.said.push(...next!.said);
      cut.add(b.id).add(next!.id);
    } else if (op === "copy") {
      note.splice(rng.int(note.length + 1), 0, { ...clone([b])[0]!, id: newId() });
      copies.add(b.id);
    }
  }
  return { note, moved, cut, copies };
}

function history(seed: number, data: Data, people: number) {
  const rng = makeRng(seed), word = makeWords();
  let id = 0;
  const newId = () => id++;
  const blocks = data !== "chaotic" ? 4 + rng.int(12) : 3 + rng.int(6);
  const base = Array.from({ length: blocks }, () => makeBlock(rng, word, newId(), data));
  return { base, writers: Array.from({ length: people }, () => write(rng, data, base, word, newId)) };
}
type History = ReturnType<typeof history>;

// ---- the judgement -----------------------------------------------------------------------------------------------------------------------------

const WORD = /[㐀-䶿]{2}/g;
const tally = (text: string) => {
  const n = new Map<string, number>();
  for (const w of text.match(WORD) ?? []) n.set(w, (n.get(w) ?? 0) + 1);
  return n;
};

/** The base blocks two writers both changed, to different ends: what a person really has to decide. */
function collides(h: History): boolean {
  return h.base.some((b) => {
    const did = h.writers.flatMap((w) => {
      const mine = w.note.find((x) => x.id === b.id);
      const content = !mine ? "removed" : w.cut.has(b.id) ? `cut:${lineOf(mine)}` : lineOf(mine) !== lineOf(b) ? `edit:${lineOf(mine)}` : null;
      const moved = w.moved.has(b.id) && mine ? `moved:${w.note.indexOf(mine)}` : null;
      return content || moved ? [{ content, moved }] : [];
    });
    const distinct = (xs: Array<string | null>) => new Set(xs.filter((x): x is string => x !== null)).size;
    return distinct(did.map((d) => d.content)) > 1 || distinct(did.map((d) => d.moved)) > 1
      || (did.some((d) => d.content === "removed") && did.some((d) => d.moved));
  });
}

const KINDS = ["typed-missing", "removed-back", "delete-vs-edit", "delete-vs-rewrite", "tick-lost", "move-lost", "order-reversed", "move-vs-delete", "duplicate", "asked-missing", "asked-needlessly", "asked-rightly", "merged-collision"] as const;
type Kind = (typeof KINDS)[number];
/** The kinds in which a change somebody made is not seen and nobody is asked (or is not offered when asked). */
const HIDDEN: readonly Kind[] = ["typed-missing", "removed-back", "delete-vs-edit", "tick-lost", "move-lost", "order-reversed", "asked-missing"];

/** `offered`: the other heads a conflict offers beside what is shown, as the view does. */
function judge(h: History, baseText: string, texts: readonly string[], merge: BodyMerge): Kind[] {
  const out: Kind[] = [];
  const collision = collides(h);
  const was = tally(baseText), held = texts.map(tally), shown = tally(merge.merged);
  const typed = new Set(held.flatMap((t) => [...t.keys()].filter((w) => !was.has(w))));
  // the most a word may stand: the base's copies and what each writer copied
  const most = (w: string) => (was.get(w) ?? 1) + held.reduce((n, t) => n + Math.max(0, (t.get(w) ?? 0) - (was.get(w) ?? 1)), 0);
  if (!merge.clean) {
    const offered = tally([merge.merged, ...texts.slice(1), ...merge.conflicts.flatMap((c) => [c.current, c.incoming])].join("\n"));
    if ([...typed].some((w) => !offered.has(w))) out.push("asked-missing");
    out.push(collision ? "asked-rightly" : "asked-needlessly");
    return out;
  }
  if (collision) out.push("merged-collision");
  if ([...typed].some((w) => !shown.has(w))) out.push("typed-missing");
  if ([...shown].some(([w, n]) => n > most(w))) out.push("duplicate");
  // a word somebody copied may stand for the copy
  const copied = (w: string) => held.some((t) => (t.get(w) ?? 0) > (was.get(w) ?? 1));
  if ([...was.keys()].some((w) => shown.has(w) && !copied(w) && held.some((t) => !t.has(w)))) out.push("removed-back");

  const baseWords = (b: Block) => b.said.map((s) => s.word);
  const goneIn = (b: Block, k: number) => !h.writers[k]!.note.some((x) => x.id === b.id) && baseWords(b).every((w) => !held[k]!.has(w));
  // Removed by one, edited by another. An edit that left none of the block's words reads the same as that block removed and a new one typed, which no
  // merge of texts can tell apart: counted beside, not as hidden.
  // nor is a copied block judged by where it came from: a copy edited, or the original rewritten beside its copy, reads as a new block
  const duplicated = (b: Block) => h.writers.some((w) => w.copies.has(b.id));
  const edits = h.base.flatMap((b) => (!duplicated(b) && h.writers.some((_, k) => goneIn(b, k)) ? h.writers.flatMap((w) => {
    const mine = w.note.find((x) => x.id === b.id);
    return mine && lineOf(mine) !== lineOf(b) ? [baseWords(b).some((word) => mine.said.some((s) => s.word === word))] : [];
  }) : []));
  if (edits.includes(true)) out.push("delete-vs-edit");
  if (edits.includes(false)) out.push("delete-vs-rewrite");
  // removed by one, only moved by another, and gone: the removal won and the move is dropped unsaid. Counted beside, as a choice to be made.
  if (h.base.some((b) => !duplicated(b) && baseWords(b).every((w) => !shown.has(w)) && h.writers.some((_, k) => goneIn(b, k))
    && h.writers.some((w) => w.moved.has(b.id) && w.note.some((x) => x.id === b.id && lineOf(x) === lineOf(b))))) out.push("move-vs-delete");

  const lines = merge.merged.split("\n");
  if (h.base.some((b) => b.kind === "task" && h.writers.some((w) => {
    const mine = w.note.find((x) => x.id === b.id);
    if (!mine || mine.done === b.done) return false;
    const holding = lines.filter((l) => mine.said.some((s) => l.includes(s.word)));
    return holding.length > 0 && holding.every((l) => l.includes("- [x]") !== mine.done);
  }))) out.push("tick-lost");

  // a block one writer moved, against every block nobody touched: the shown order must be that writer's
  const offset = (words: readonly string[]) => Math.min(...words.map((w) => merge.merged.indexOf(w)).filter((i) => i >= 0));
  const untouched = h.base.filter((z) => h.writers.every((w) => {
    const mine = w.note.find((x) => x.id === z.id);
    return !!mine && lineOf(mine) === lineOf(z) && !w.moved.has(z.id) && !w.cut.has(z.id);
  }));
  const lost = h.base.some((m) => {
    const movers = h.writers.filter((w) => w.moved.has(m.id));
    // where a copied word, or a block split or joined, stands does not say where the block does
    if (movers.length !== 1 || h.writers.some((w) => !w.note.some((x) => x.id === m.id)) || baseWords(m).some(copied) || duplicated(m) || h.writers.some((w) => w.cut.has(m.id))) return false;
    const note = movers[0]!.note, at = note.findIndex((x) => x.id === m.id);
    // a block moved and rewritten whole reads as one removed and another typed
    if (!baseWords(m).some((w) => note[at]!.said.some((s) => s.word === w))) return false;
    const mine = offset(baseWords(m));
    return untouched.some((z) => {
      const theirs = note.findIndex((x) => x.id === z.id), there = offset(baseWords(z));
      return !baseWords(z).some(copied) && !duplicated(z) && Number.isFinite(mine) && Number.isFinite(there) && at < theirs !== mine < there;
    });
  });
  if (lost) out.push("move-lost");

  // two words the base and every writer who has both put in one order, shown the other way round. Only words every text holds at most once, and at
  // least one writer holds both of.
  const stands = [merge.merged, baseText, ...texts].map((t) => {
    const at = new Map<string, number>();
    for (const m of t.matchAll(WORD)) at.set(m[0], at.has(m[0]) ? -1 : m.index);
    return at;
  });
  const single = [...stands[1]!.keys()].filter((w) => stands[0]!.has(w) && stands.every((at) => at.get(w) !== -1));
  const reversed = single.some((a) => single.some((b) => stands[1]!.get(a)! < stands[1]!.get(b)! && stands[0]!.get(a)! > stands[0]!.get(b)!
    && stands.slice(2).some((at) => at.has(a) && at.has(b))
    && stands.slice(2).every((at) => !at.has(a) || !at.has(b) || at.get(a)! < at.get(b)!)));
  if (reversed) out.push("order-reversed");
  return out;
}

// ---- the three merges --------------------------------------------------------------------------------------------------------------------------

const RULES = ["lines", "rule5", "rule6"] as const;
type Rule = (typeof RULES)[number];

/** `texts`: the heads, newest first. The line merge folds them oldest first, as the view does (services/noteMerge linesOfHeads). */
async function answer(rule: Rule, base: string, texts: readonly string[]): Promise<BodyMerge & { path: string }> {
  if (rule === "lines") {
    const [oldest, ...rest] = [...texts].reverse();
    return rest.reduce<BodyMerge & { path: string }>((so, next) => {
      const r = mergeBody(base, next, so.merged);
      return { merged: r.merged, clean: so.clean && r.clean, conflicts: [...so.conflicts, ...r.conflicts], path: "lines" };
    }, { merged: oldest!, clean: true, conflicts: [], path: "lines" });
  }
  const heads = texts.map((text, k) => ({ text, stamp: { wall: 100 - k, counter: 0, origin: "abc"[k]!, seq: 1 } }));
  const r = await mergeHeadsByParagraphs("measure", heads, base, rule === "rule6");
  if ("reason" in r) throw new Error(`no answer: ${r.reason}`);
  return { ...r.merge, path: r.path };
}

// ---- the run -----------------------------------------------------------------------------------------------------------------------------------

const runs = Number(process.argv[2] ?? 10_000);
const seeds = process.argv.length > 3 ? process.argv.slice(3).map(Number) : [8120001, 9230002, 1340003];
const counts = new Map<string, number>();
const shortest = new Map<string, { size: number; text: string }>();
/** The made-up words of an example as 詞1, 詞2…, in the order they are first met. */
const readable = (text: string) => {
  const names = new Map<string, string>();
  return text.replace(WORD, (w) => names.get(w) ?? names.set(w, `詞${names.size + 1}`).get(w)!);
};
const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

for (const data of DATA) {
  for (const people of [2, 3]) {
    for (const seed of seeds) {
      for (let i = 0; i < runs; i++) {
        const h = history(seed * 1000 + i, data, people);
        const base = render(h.base), texts = h.writers.map((w) => render(w.note));
        // fewer than two different changed versions is nothing to merge
        if (new Set(texts.filter((t) => t !== base)).size < 2) continue;
        add(`${data}|${people}|${seed}|histories`);
        const askedNeedlessly = new Set<Rule>();
        for (const rule of RULES) {
          const merge = await answer(rule, base, texts);
          const kinds = judge(h, base, texts, merge);
          for (const kind of kinds) add(`${data}|${people}|${seed}|${rule}|${kind}`);
          if (kinds.some((k) => HIDDEN.includes(k))) add(`${data}|${people}|${seed}|${rule}|hidden`);
          if (kinds.includes("asked-needlessly")) {
            askedNeedlessly.add(rule);
            add(`path|${data}|${rule}|${merge.path}`);
            const size = base.length + texts.join("").length, key = `${data}|only-rule6`;
            if (rule === "rule6" && !askedNeedlessly.has("lines") && !askedNeedlessly.has("rule5") && size < (shortest.get(key)?.size ?? Infinity)) {
              shortest.set(key, { size, text: [`# ${data}, ${people} writers, history ${seed * 1000 + i}, answered by ${merge.path}`, "base:", base,
                ...texts.flatMap((t, k) => [`writer ${"ABC"[k]}:`, t]), "rule 6 asked, shown:", merge.merged].join("\n") });
            }
          }
          const size = base.length + texts.join("").length;
          for (const kind of kinds) {
            const key = `${data}|${kind}|${rule}`;
            if (size >= (shortest.get(key)?.size ?? Infinity)) continue;
            const text = [`# ${data}, ${people} writers, history ${seed * 1000 + i}`, "base:", base, ...texts.flatMap((t, k) => [`writer ${"ABC"[k]}:`, t]),
              merge.clean ? "said merged:" : "asked, shown:", merge.merged].join("\n");
            shortest.set(key, { size, text });
          }
        }
      }
      console.error(`${data} ${people} ${seed} done`);
    }
  }
}

console.log(`histories per cell: ${runs}; seeds: ${seeds.join(", ")}\n`);
console.log(`| data | writers | seed | histories | rule | hidden (any) | ${KINDS.join(" | ")} |`);
console.log(`|${" --- |".repeat(6 + KINDS.length)}`);
for (const data of DATA) {
  for (const people of [2, 3]) {
    for (const seed of seeds) {
      for (const rule of RULES) {
        const at = (k: string) => counts.get(`${data}|${people}|${seed}|${rule}|${k}`) ?? 0;
        console.log(`| ${data} | ${people} | ${seed} | ${counts.get(`${data}|${people}|${seed}|histories`) ?? 0} | ${rule} | ${at("hidden")} | ${KINDS.map(at).join(" | ")} |`);
      }
    }
  }
}
console.log("\n## which way the needless questions were answered\n\n| data | rule | paragraphs | moved | lines |\n| --- | --- | --- | --- | --- |");
for (const data of DATA) {
  for (const rule of RULES) console.log(`| ${data} | ${rule} | ${["paragraphs", "moved", "lines"].map((p) => counts.get(`path|${data}|${rule}|${p}`) ?? 0).join(" | ")} |`);
}
console.log("\n## shortest examples");
for (const data of DATA) {
  const found = shortest.get(`${data}|only-rule6`);
  if (found) console.log(`\n### ${data}: asked needlessly by rule6 only\n\n\`\`\`\n${readable(found.text)}\`\`\``);
}
for (const data of DATA) {
  for (const kind of KINDS) {
    // a collision asked about is what should happen, and one said merged by the other rules is counted only
    if (kind === "asked-rightly" || kind === "merged-collision") continue;
    for (const rule of RULES) {
      const found = shortest.get(`${data}|${kind}|${rule}`);
      if (found) console.log(`\n### ${data}: ${kind} — ${rule}\n\n\`\`\`\n${readable(found.text)}\`\`\``);
    }
  }
}
process.exit(0);
