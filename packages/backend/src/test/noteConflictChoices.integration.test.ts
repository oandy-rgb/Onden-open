// What a choice between two versions may write and what it has to say (services/noteConflicts.ts): no paragraph more often than a version holds it, every
// paragraph a choice leaves out listed with that choice, a frontmatter block kept at the top, and the attributes following the text that is saved last.
// Two and three real nodes through the routes. SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import type { NoteConflictView } from "@onden/contract";
import { q } from "../db.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { everyPair, exchange, settleOver, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

/** The entry of note_body_edits.parent_keys that says a record is incomplete (spine/bodyParents.ts). */
const INCOMPLETE_HOLD = `b:${"0".repeat(64)}`;
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const call = (p: Peer, method: string, path: string, body?: unknown) => on(p, () => p.call(method, path, body));
const settled = (p: Peer) => on(p, () => awaitAllDispatchers());
const view = (p: Peer, id: string) => call(p, "GET", `/api/sync/conflicts/${id}`) as Promise<NoteConflictView>;
const loaded = async (p: Peer, id: string) => (await call(p, "GET", `/api/nodes/${id}`) as { markdown: string }).markdown;
const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
const type = async (p: Peer, id: string, from: string, to: string) => {
  const shown = await loaded(p, id);
  await call(p, "PATCH", `/api/nodes/${id}`, { markdown: shown.replace(from, to), base_markdown: shown });
  await settled(p);
  await new Promise((r) => setTimeout(r, 5));
};
const save = async (p: Peer, id: string, markdown: string, base: string) => {
  await call(p, "PATCH", `/api/nodes/${id}`, { markdown, base_markdown: base });
  await settled(p);
  await new Promise((r) => setTimeout(r, 5));
};
const meet = async (a: Peer, b: Peer) => { await exchange(b, a); await exchange(a, b); };
async function made(base: string, maker: "A" | "B" = "A"): Promise<{ a: Peer; b: Peer; c: Peer; id: string }> {
  const [a, b, c] = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
  const from = maker === "A" ? a : b;
  const id = ((await call(from, "POST", "/api/nodes", { title: "Plan", markdown: base, space_id: from.space })) as { id: string }).id;
  await settled(from);
  await exchange(from, from === a ? b : a);
  await exchange(from, c);
  return { a, b, c, id };
}
async function choose(p: Peer, id: string, choice: "keep" | "use" | "both"): Promise<string> {
  const v = await view(p, id);
  await call(p, "POST", `/api/sync/conflicts/${id}/resolve`, { token: v.token, choice: choice === "use" ? { use: v.versions[0]!.id } : choice });
  await settled(p);
  return loaded(p, id);
}

const P = ["P1.", "P2.", "P3.", "P4.", "P5."];

describe.skipIf(!isTestDb)("a paragraph the other device added, then typing next to it on the view of both", () => {
  for (const [maker, near, typed] of [["A", "P4.", "P4 typedA."], ["B", "P3.", "P3 typedA."]] as const) {
    for (const choice of ["use", "both"] as const) {
      it(`${choice}, made by ${maker}, typing in ${near} the added paragraph is there once`, async () => {
        const { a, b, id } = await made(note(...P), maker);
        await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nMilk, eggs.\n\nP4.");
        await type(a, id, "P2.", "A2.");
        await meet(a, b);
        await type(a, id, near, typed);
        const p3 = near === "P3." ? typed : "P3.";
        const p4 = near === "P4." ? typed : "P4.";
        const v = await view(a, id);
        expect(v.versions[0]!.text).toBe(note("P1.", "B2.", p3, "Milk, eggs.", p4, "P5."));
        expect(await choose(a, id, choice)).toBe(choice === "use"
          ? note("P1.", "B2.", p3, "Milk, eggs.", p4, "P5.")
          : note("P1.", "A2.", "B2.", p3, "Milk, eggs.", p4, "P5."));
      }, 600_000);
    }
  }

  it("the change record of that typing says it is incomplete; typing on a view that holds everything does not", async () => {
    const { a, b, id } = await made(note(...P));
    await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nMilk, eggs.\n\nP4.");
    await type(a, id, "P2.", "A2.");
    await meet(a, b);
    const marked = () => on(a, async () => (await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM note_body_edits WHERE note_id = $1 AND $2 = ANY(parent_keys)`, [id, INCOMPLETE_HOLD])).rows[0]!.n);
    expect(await marked()).toBe("0");
    await type(a, id, "P4.", "P4 typedA.");
    expect(await marked()).toBe("1");
    await choose(a, id, "keep");
    await type(a, id, "P5.", "P5 typed.");
    expect(await marked()).toBe("1");
  }, 600_000);
});

describe.skipIf(!isTestDb)("an undo on the view of both, then a choice", () => {
  for (const choice of ["use", "both"] as const) {
    it(`${choice}: the undo's record says what it held, and the word taken back stays out`, async () => {
      const { a, b, id } = await made(note(...P));
      await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nB4.");
      await type(a, id, "P2.", "A2.");
      await meet(a, b);
      await type(a, id, "P5.", "P5 typedA.");
      const records = () => on(a, async () => (await q<{ all: string; marked: string }>(
        `SELECT count(*) FILTER (WHERE cardinality(parent_keys) > 1)::text AS all, count(*) FILTER (WHERE $2 = ANY(parent_keys))::text AS marked
           FROM note_body_edits WHERE note_id = $1`, [id, INCOMPLETE_HOLD])).rows[0]!);
      const before = await records();
      const event = await on(a, async () => (await q<{ id: string }>(
        `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id);
      await on(a, async () => { expect(await restoreEvent(event, { actor: a.owner, workspaceId: a.ws, cascade: false })).toHaveProperty("restored", true); });
      await settled(a);
      // the other version still stands, so the undo's record holds versions and is marked incomplete, as the save's was
      expect(await records()).toEqual({ all: String(Number(before.all) + 1), marked: String(Number(before.marked) + 1) });
      expect(await loaded(a, id)).not.toContain("typedA");
      const v = await view(a, id);
      expect(v.versions[0]!.text).toBe(note("P1.", "B2.", "P3.", "B4.", "P5."));
      expect(await choose(a, id, choice)).toBe(choice === "use"
        ? note("P1.", "B2.", "P3.", "B4.", "P5.")
        : note("P1.", "A2.", "B2.", "P3.", "B4.", "P5."));
    }, 600_000);
  }
});

describe.skipIf(!isTestDb)("three devices whose versions share an added paragraph", () => {
  it("both: the shared paragraph and every changed one are there once", async () => {
    const { a, b, c, id } = await made(note("P1.", "P2.", "P3.", "P4.", "P5."));
    await type(b, id, "P2.", "P2.\n\nX.");
    await exchange(b, c);
    await type(c, id, "P2.", "C2.");
    await type(c, id, "P3.", "C3.");
    await type(b, id, "P4.", "B4.");
    await type(a, id, "P2.", "A2.");
    await exchange(c, a);
    await exchange(b, a);
    const got = await choose(a, id, "both");
    const paragraphs = got.trim().split("\n\n");
    expect(paragraphs.filter((p, i) => paragraphs.indexOf(p) !== i)).toEqual([]);
    for (const word of ["A2.", "C2.", "X.", "C3.", "B4."]) expect(paragraphs).toContain(word);
  }, 600_000);
});

describe.skipIf(!isTestDb)("every choice says what it leaves out", () => {
  it("keep, use and both each list the paragraphs on screen that their result does not have", async () => {
    const { a, b, id } = await made(note(...P));
    await save(b, id, note("P1.", "B2.", "P3.", "P5."), note(...P)); // B changed P2 and took P4 out
    await save(a, id, note("P1.", "A2.", "P3.", "P4.", "P5."), note(...P));
    await meet(a, b);
    const v = await view(a, id);
    expect(v.current.text).toBe(note("P1.", "A2.", "P3.", "P5."));
    expect(v.versions[0]!.text).toBe(note("P1.", "B2.", "P3.", "P5."));
    expect(v.keep_drops).toEqual(["B2."]);
    expect(v.versions[0]!.drops).toEqual(["A2."]);
    expect(v.both_drops).toEqual([]);
  }, 600_000);
});

describe.skipIf(!isTestDb)("both versions added a frontmatter block and a title, and wrote the same paragraph differently", () => {
  const base = "Old.\n";
  const front = (...lines: string[]) => `---\n${lines.join("\n")}\n---\n`;
  const titled = (paragraph: string) => `# Plan\n\n${paragraph}\n`;

  it("both keeps one block at the top and the title once, and says which value stays out", async () => {
    const { a, b, id } = await made(base);
    await save(b, id, `${front("stage: s2")}${titled("By B.")}`, base);
    await save(a, id, `${front("stage: s3")}${titled("By A.")}`, base);
    await meet(a, b);
    const v = await view(a, id);
    const got = await choose(a, id, "both");
    expect(got.match(/^---$/gm)).toHaveLength(2);
    expect(got.startsWith("---\n")).toBe(true);
    expect(got.match(/^# Plan$/gm)).toHaveLength(1);
    for (const words of ["By A.", "By B."]) expect(got).toContain(words);
    const out = ["stage: s2", "stage: s3"].filter((line) => !got.includes(line));
    expect(v.both_drops).toEqual(out);
  }, 600_000);
});

describe.skipIf(!isTestDb)("attributes follow the text that is saved last", () => {
  const text = (stage: string | null, last = "Last.") => `${stage === null ? "" : `---\nstage: ${stage}\n---\n`}# Plan\n\n${last}\n`;
  const stageOf = (p: Peer, id: string) => on(p, async () => (await q<{ v: string }>(
    `SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = 'stage'`, [id])).rows[0]?.v ?? null);

  it("use of a version that took the field out: no device keeps the attribute", async () => {
    const { a, b, id } = await made(text("s1"));
    await save(b, id, text(null), text("s1"));
    await save(a, id, text("s3"), text("s1"));
    await meet(a, b);
    expect(await choose(a, id, "use")).toBe(text(null));
    await meet(a, b);
    for (const p of [a, b]) expect(await stageOf(p, id), p.name).toBeNull();
  }, 600_000);

  it("an attribute set by hand on both: the view names it with both values, and a changed value changes the token", async () => {
    const { a, b, c, id } = await made(text(null));
    const put = async (p: Peer, value: string) => { await call(p, "PUT", `/api/nodes/${id}/attributes/owner`, { value }); await settled(p); await new Promise((r) => setTimeout(r, 5)); };
    await put(b, "bob");
    await put(a, "ann");
    await meet(a, b);
    const v = await view(a, id);
    expect(v.fields).toEqual([{ name: "owner", shown: "ann", others: ["bob"] }]);
    await put(c, "carol"); // a third device that saw neither
    await exchange(c, a);
    const now = await view(a, id);
    expect(now.token).not.toBe(v.token);
    await expect(call(a, "POST", `/api/sync/conflicts/${id}/resolve`, { token: v.token, choice: "keep" })).rejects.toThrow(/409.*conflict_changed/);
  }, 600_000);
});

const TABLE = "| 名稱 | 值 |\n| --- | --- |\n| 甲 | 1 |";

describe.skipIf(!isTestDb)("a repeated list item is dropped and the list still ends where it did", () => {
  const list = (...items: string[]) => items.map((item) => `- ${item}`).join("\n");
  for (const after of [TABLE, "After the list."]) {
    for (const choice of ["use", "both"] as const) {
      it(`${choice}: the blank line before ${after === TABLE ? "the table" : "the paragraph"} stays`, async () => {
        const { a, b, id } = await made(note(list("蘋果", "香蕉"), after, "P2."));
        await save(b, id, note(list("蘋果", "香蕉", "牛奶"), after, "B2."), note(list("蘋果", "香蕉"), after, "P2."));
        await type(a, id, "P2.", "A2.");
        await meet(a, b);
        await type(a, id, "香蕉", "香蕉兩根");
        const items = list("蘋果", "香蕉兩根", "牛奶");
        // nor do the lists of what is left out name what is still there
        const v = await view(a, id);
        for (const drops of [v.versions[0]!.drops, v.both_drops]) {
          expect(drops).not.toContain("- 牛奶");
          expect(drops).not.toContain(after);
        }
        expect(await choose(a, id, choice)).toBe(choice === "use" ? note(items, after, "B2.") : note(items, after, "A2.", "B2."));
      }, 600_000);
    }
  }
});

describe.skipIf(!isTestDb)("a short paragraph both sides wrote twice", () => {
  it("both keeps as many as the side that wrote more, and the other choices list each copy they do not have", async () => {
    const { a, b, id } = await made("Start.\n");
    const day = (date: string, words: string) => note(`## ${date}`, "- 運動", "### 心得", words);
    await save(b, id, note(day("12/24", "b.").trim(), day("12/25", "c.").trim()), "Start.\n");
    await save(a, id, day("12/26", "a."), "Start.\n");
    await meet(a, b);
    const v = await view(a, id);
    const got = await choose(a, id, "both");
    const count = (text: string, part: string) => text.trim().split(/\n\n+/).filter((p) => p === part).length;
    const screens = [v.current.text, ...v.versions.map((x) => x.text!)];
    let listed = 0;
    for (const part of ["- 運動", "### 心得"]) {
      const most = Math.max(...screens.map((s) => count(s, part)));
      expect(count(got, part), part).toBe(most);
      expect(v.both_drops.filter((p) => p === part), part).toHaveLength(0);
      for (const [text, drops] of [[v.current.text, v.keep_drops], [v.versions[0]!.text!, v.versions[0]!.drops]] as const) {
        expect(drops.filter((p) => p === part), part).toHaveLength(most - count(text, part));
        listed += most - count(text, part);
      }
    }
    expect(listed).toBeGreaterThan(0);
  }, 600_000);
});

describe.skipIf(!isTestDb)("paragraphs two blank lines apart, set one apart on one device", () => {
  const base = "P1.\n\n\nP2.\n\n\nP3.\n";
  for (const choice of ["use", "both"] as const) {
    it(`${choice}: no two paragraphs run together`, async () => {
      const { a, b, id } = await made(base);
      await save(b, id, note("P1.", "P2.", "B3."), base);
      await save(a, id, "P1 A.\n\n\nP2.\n\n\nA3.\n", base);
      await meet(a, b);
      const v = await view(a, id);
      expect(v.versions[0]!.text).toBe(note("P1 A.", "P2.", "B3."));
      for (const drops of [v.versions[0]!.drops, v.both_drops]) {
        expect(drops).not.toContain("P1 A.");
        expect(drops).not.toContain("P2.");
      }
      expect(await choose(a, id, choice)).toBe(choice === "use"
        ? note("P1 A.", "P2.", "B3.")
        : note("P1 A.", "P2.", "A3.", "B3."));
    }, 600_000);
  }
});

describe.skipIf(!isTestDb)("a second save from a window still on the first view of both", () => {
  it.each([
    ["use", note("P1 two.", "B2.", "P3.", "Milk.", "P4.", "P5 one.")],
    ["both", note("P1 two.", "A2.", "B2.", "P3.", "Milk.", "P4.", "P5 one.")],
  ] as const)("%s keeps what both windows typed, once", async (choice, want) => {
    const { a, b, id } = await made(note(...P));
    await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nMilk.\n\nP4.");
    await type(a, id, "P2.", "A2.");
    await meet(a, b);
    const seen = await loaded(a, id);
    await save(a, id, seen.replace("P5.", "P5 one."), seen);
    await save(a, id, seen.replace("P1.", "P1 two."), seen);
    expect(await choose(a, id, choice)).toBe(want);
  }, 600_000);
});

describe.skipIf(!isTestDb)("a window left open on an older text, among three devices (#3538)", () => {
  const swap = (text: string, from: string, to: string) => text.replace(from, to);
  it("both: a window still on this device's own first text brings no old paragraph back", async () => {
    const { a, b, c, id } = await made(note(...P));
    const start = note(...P), mine = swap(start, "P2.", "P2. a1");
    await save(a, id, mine, start);
    await save(b, id, swap(swap(start, "P2.", "P2. b1"), "P4.", "Milk.\n\nP4."), start);
    await meet(a, b);
    const seenA = await loaded(a, id), seenB = await loaded(b, id);
    await save(c, id, swap(start, "P5.", "P5.\n\nthree"), start);
    await save(a, id, swap(seenA, "P1.", "P1.\n\none"), seenA);
    await save(b, id, swap(seenB, "P4.", "P4. two"), seenB);
    await exchange(c, a);
    await save(a, id, swap(mine, "P5.", "P5. old"), mine);
    await settleOver(everyPair([a, b, c]));
    expect(await choose(a, id, "both")).toBe(note("P1.", "one", "P2. b1", "P2. a1", "P3.", "Milk.", "P4. two", "P5. old", "three"));
  }, 600_000);
  it("two devices save from one view of both after the screen has left it: A2 stays on offer", async () => {
    const { a, b, c, id } = await made(note(...P));
    await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nMilk.\n\nP4.");
    await type(a, id, "P2.", "A2.");
    await exchange(b, a); await exchange(a, c); await exchange(b, c); // B has not heard A
    const seen = await loaded(a, id);
    await type(b, id, "B2.", "B2. more"); await type(b, id, "P5.", "P5. b5");
    await exchange(b, a);
    await save(a, id, swap(seen, "P1.", "P1. one"), seen);
    await save(c, id, swap(seen, "P4.", "P4. two"), seen);
    await settleOver(everyPair([a, b, c]));
    const v = await view(a, id);
    expect([await loaded(a, id), ...v.versions.map((x) => x.text)].join("\n")).toContain("A2.");
  }, 600_000);
  it.each([
    ["use", note("P1 two.", "B2.", "P3.", "Milk.", "P4.", "Five!")],
    ["both", note("P1 two.", "A2.", "B2.", "P3.", "Milk.", "P4.", "Five!")],
  ] as const)("%s: the screen rewrote a line of the view of both before an older window saves", async (choice, want) => {
    const { a, b, id } = await made(note(...P));
    await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nMilk.\n\nP4.");
    await type(a, id, "P2.", "A2.");
    await meet(a, b);
    const seen = await loaded(a, id);
    await save(a, id, seen.replace("P5.", "Five!"), seen);
    await save(a, id, seen.replace("P1.", "P1 two."), seen);
    expect(await choose(a, id, choice)).toBe(want);
  }, 600_000);
  it("a list item is not there because another one ends like it", async () => {
    const start = note("P1.", "P2.", "P3.", "P4."), one = start.replace("P1.", "P1.\n\n- 蛋");
    const { a, b, c, id } = await made(start);
    await save(b, id, one, start);
    await exchange(b, c);
    const other = start.replace("P4.", "P4.\n\n- 雞蛋");
    await save(a, id, other, start);
    await save(a, id, other.replace("P3.", "P3. a"), other);
    await exchange(a, b);
    await save(b, id, one.replace("P2.", "P2. b"), one);
    await save(c, id, one.replace("P3.", "P3.\n\nccc"), one);
    await meet(b, c);
    const v = await view(b, id);
    expect([await loaded(b, id), ...v.versions.map((x) => x.text)].join("\n")).toContain("- 蛋");
  }, 600_000);
});
