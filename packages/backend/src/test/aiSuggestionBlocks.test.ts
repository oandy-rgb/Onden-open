import { describe, expect, it } from "vitest";
import { applyItems, decodeUnit, judgeOnNote, MAX_PARAGRAPHS, proposeItems, SuggestionTooLargeError } from "../services/aiSuggestionBlocks.js";

const doc = (...paragraphs: string[]) => paragraphs.join("\n\n") + "\n";

describe("proposeItems / applyItems", () => {
  const base = doc("# Title", "first", "second", "third");

  it("turns every change into a place and back into the proposal", () => {
    const cases = [
      doc("# Title", "first", "SECOND", "third"),
      doc("# Title", "second", "third"),
      doc("# Title", "first", "second", "NEW", "third"),
      doc("NEW", "# Title", "first", "second", "third"),
      doc("# Title", "first", "second", "third", "NEW LAST"),
      doc("# Title", "first", "two", "extra", "third"),
      doc("# Title", "uno", "third"),
      "\n",
    ];
    for (const proposed of cases) {
      const items = proposeItems(base, proposed);
      expect(applyItems(base, items).markdown, JSON.stringify(proposed)).toBe(proposed);
    }
  });

  it("gives one item per changed paragraph and none for an identical text", () => {
    expect(proposeItems(base, base)).toEqual([]);
    const items = proposeItems(base, doc("# Title", "FIRST", "second", "THIRD"));
    expect(items.map((i) => i.kind)).toEqual(["replace", "replace"]);
  });

  it("applies only the chosen items", () => {
    const items = proposeItems(base, doc("# Title", "FIRST", "second", "THIRD"));
    expect(applyItems(base, [items[1]!]).markdown).toBe(doc("# Title", "first", "second", "THIRD"));
  });

  it("tells the n-th identical paragraph apart", () => {
    const twin = doc("same", "mid", "same");
    const items = proposeItems(twin, doc("same", "mid", "changed"));
    expect(items).toEqual([{ kind: "replace", baseText: "same", baseOccurrence: 1, newText: "changed" }]);
    expect(applyItems(twin, items).markdown).toBe(doc("same", "mid", "changed"));
  });

  it("reports a place that is not in the base instead of guessing", () => {
    const r = applyItems(base, [{ kind: "replace", baseText: "gone", baseOccurrence: 0, newText: "x" }]);
    expect(r.missing).toEqual([0]);
    expect(r.markdown).toBe(base);
  });

  it("keeps a code fence with blank lines in one place and each list item separate", () => {
    const md = "intro\n\n```js\na\n\nb\n```\n\n- one\n- two\n";
    const items = proposeItems(md, md.replace("b\n```", "B\n```").replace("- two", "- TWO"));
    expect(items.map((i) => i.kind)).toEqual(["replace", "replace"]);
    expect(applyItems(md, items).markdown).toBe(md.replace("b\n```", "B\n```").replace("- two", "- TWO"));
    // a new list item joins the list with the list's newline
    const added = proposeItems(md, md + "- three\n");
    expect(applyItems(md, added).markdown).toBe(md + "- three\n");
  });

  it("round-trips untouched text, odd separators included", () => {
    for (const md of ["a\n\nb", "a\n\n\n\nb\n", "", "only\n", "---\ntitle: x\n---\n\nbody\n"]) {
      expect(applyItems(md, []).markdown).toBe(md);
    }
    // a rule right above a fence reads as front matter when the two are cut on their own: only the note's gap keeps them
    const ruled = "a\n\n---\n```\n\n---\n";
    expect(applyItems(ruled, []).markdown).toBe(ruled);
  });

  it("a rewritten paragraph is the AI's text as written: `^id` is plain text now, none is kept or added (the anchor moves with the text)", () => {
    const md = "alpha ^ab12cd\n\nbeta\n";
    expect(applyItems(md, proposeItems(md, "ALPHA\n\nbeta\n")).markdown).toBe("ALPHA\n\nbeta\n");
    expect(applyItems(md, proposeItems(md, "ALPHA ^zz99zz\n\nbeta\n")).markdown).toBe("ALPHA ^zz99zz\n\nbeta\n");
    const quote = "> a\n^q1w2e3\n\nbeta\n";
    expect(applyItems(quote, proposeItems(quote, "> A\n\nbeta\n")).markdown).toBe("> A\n\nbeta\n");
  });

  it("refuses a note too long to cut into places", () => {
    const many = Array.from({ length: MAX_PARAGRAPHS + 1 }, (_, i) => `p${i}`);
    expect(() => proposeItems(doc(...many), doc("x"))).toThrow(SuggestionTooLargeError);
  });
});

describe("what the reader sees decides what is a place", () => {
  const take = (base: string, proposed: string, pick: (i: number) => boolean = () => true) =>
    applyItems(base, proposeItems(base, proposed).filter((_, i) => pick(i))).markdown;

  it("a change of indentation is a place: code, nested lists, hard line breaks, full-width indent", () => {
    for (const [before, after] of [
      ["```py\nif x:\n    y()\n```\n", "```py\nif x:\n  y()\n```\n"],
      ["- a\n  - b\n", "- a\n- b\n"],
      ["line one  \nline two\n", "line one\nline two\n"],
      ["\u3000\u3000indented text\n", "indented text\n"],
    ]) {
      expect(proposeItems(before, after).length, JSON.stringify(after)).toBeGreaterThan(0);
      expect(take(before, after), JSON.stringify(after)).toBe(after);
    }
    // …while a trailing space on a line shows nothing
    expect(proposeItems("a b \n\nc\n", "a b\n\nc\n")).toEqual([]);
  });

  it("a gap that only changes spacing is stored as such, and the text of the place is unchanged", () => {
    const items = proposeItems("- a\n\n- b\n", "- a\n- b\n");
    expect(items).toHaveLength(1);
    expect(decodeUnit(items[0]!.kind === "delete" ? "" : items[0]!.newText).text).toBe(items[0]!.baseText);
  });

  it("adding after the last paragraph is an insert, not a second 'change' of the last paragraph", () => {
    for (const [before, after] of [
      ["- a\n", "- a\n- b\n"], ["- a\n", "- a\n\n- b\n"], ["text\n", "text\n\n- b\n"], ["# h\n", "# h\ntext\n"],
    ]) {
      const items = proposeItems(before, after);
      expect(items.map((i) => i.kind), after).toEqual(["insert"]);
      expect(applyItems(before, items).markdown, after).toBe(after);
    }
  });

  it("a blank line the AI adds or drops after a heading is written, even though it shows nothing; one against two is not", () => {
    // only the blank line differs: still a suggestion, never 'nothing to suggest'
    expect(proposeItems("# H\ntext\n\n- a\n- b\n", "# H\n\ntext\n\n- a\n- b\n")).toHaveLength(1);
    for (const [before, after] of [
      ["# H\ntext\n\n- a\n- b\n", "# H\n\ntext\n\n- a\n- b\n"],
      ["# H\ntext\n\n- a\n- b\n", "# H\n\ntext\n\n- a\n- b\n- c\n"],
      ["# H\n\ntext\n", "# H\ntext\n"],
      ["### 背景\n\n- x\n", "### 背景\n- x\n- y\n"],
    ]) expect(take(before, after), JSON.stringify(after)).toBe(after);
    expect(proposeItems("a\n\nb\n", "a\n\n\n\nb\n")).toEqual([]);
  });

  it("a paragraph with an id moved to the very top: its new place alone never repeats the id", () => {
    const base = "# 標題\n\n結論 ^c1\n";
    const proposed = "結論 ^c1\n\n# 標題\n";
    const items = proposeItems(base, proposed);
    expect(take(base, proposed)).toBe(proposed);
    const insert = items.findIndex((i) => i.kind === "insert");
    expect(take(base, proposed, (i) => i === insert).match(/\^c1/g)).toHaveLength(1);
  });

  it("a moved paragraph with an id: its new place alone never gives two blocks the same id; its old place alone loses it", () => {
    const base = "first ^aa11aa\n\nsecond\n\nthird\n";
    const proposed = "second\n\nthird\n\nfirst ^aa11aa\n";
    const items = proposeItems(base, proposed);
    expect(take(base, proposed)).toBe(proposed);
    const insert = items.findIndex((i) => i.kind === "insert");
    const added = take(base, proposed, (i) => i === insert);
    expect(added.match(/\^aa11aa/g)).toHaveLength(1);
    expect(added).toContain("first ^aa11aa\n\nsecond");
    const removed = take(base, proposed, (i) => items[i]!.kind === "delete");
    expect(removed).not.toContain("first");
  });

  it("a text with its front matter taken out and a paragraph put first: the paragraph lands after the front matter when only it is accepted", () => {
    const base = "---\ntitle: x\n---\n\nbody\n";
    const proposed = "# Intro\n\nbody\n";
    const items = proposeItems(base, proposed);
    expect(items.map((i) => i.kind).sort()).toEqual(["delete", "insert"]);
    expect(take(base, proposed)).toBe(proposed);
    const added = take(base, proposed, (i) => items[i]!.kind === "insert");
    expect(added.startsWith("---\ntitle: x\n---")).toBe(true);
    expect(added).toContain("# Intro");
  });

  it("taking a spacing place and refusing the delete between does not turn the next text into a lazy line of the list item", () => {
    const base = "- a\n\npara\n\n- b\n";
    const proposed = "- a\n- b\n";
    const items = proposeItems(base, proposed);
    const result = take(base, proposed, (i) => items[i]!.kind === "replace");
    expect(result).toBe("- a\n\npara\n\n- b\n"); // a's own spacing is now tight, but a blank line stays before the text
    const noPara = take(base, proposed, (i) => items[i]!.kind === "replace" || items[i]!.kind === "delete");
    expect(noPara).toBe(proposed);
  });

  it("a text line the proposal itself puts right after a list item or quote stays there: the proposal's adjacency is kept", () => {
    for (const [before, after] of [
      ["- a\ncont\n", "- A\ncont\n"],
      ["- a\n  cont\n", "- a\ncont\n"],
      ["> q\nnext\n", "> Q\nnext\n"],
      ["- a\n\ncont\n", "- A\ncont\n"],
    ]) {
      expect(take(before, after), JSON.stringify(after)).toBe(after);
    }
  });

  it("a blank line made to keep blocks apart is written with the note's own line ending", () => {
    const base = "- a\r\n\r\npara\r\n\r\n- b\r\n";
    const items = proposeItems(base, "- a\n- b\n");
    const out = take(base, "- a\n- b\n", (i) => items[i]!.kind === "replace");
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("a Windows-line-ending note stays Windows line endings", () => {
    const base = "# T\r\n\r\nalpha\r\n\r\nbeta\r\n";
    const out = take(base, "# T\n\nALPHA\nline two\n\nbeta\n");
    expect(out).toBe("# T\r\n\r\nALPHA\r\nline two\r\n\r\nbeta\r\n");
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

describe("a moved paragraph and its ^id", () => {
  const only = (items: ReturnType<typeof proposeItems>, kind: "insert" | "delete") => items.filter((i) => i.kind === kind);
  const base = "intro\n\na ^x\n\nb ^x\n\nc\n\nd\n";
  const items = proposeItems(base, "intro\n\na ^x\n\nc\n\nd\n\nb ^x\n");

  it("in a note that repeats an id, the new place alone leaves the id with the moved paragraph's own old place", () => {
    expect(items.map((i) => i.kind).sort()).toEqual(["delete", "insert"]);
    expect(applyItems(base, only(items, "insert")).markdown).toBe("intro\n\na ^x\n\nb ^x\n\nc\n\nd\n\nb\n");
    expect(applyItems(base, items).markdown).toBe("intro\n\na ^x\n\nc\n\nd\n\nb ^x\n");
  });

  it("keeps its id where the note no longer has the old place", () => {
    const changed = base.replace("b ^x\n\n", "");
    expect(applyItems(changed, only(items, "insert")).markdown).toBe("intro\n\na ^x\n\nc\n\nd\n\nb ^x\n");
  });

  it("an insert with no text in it adds nothing readable and does not stop the others", () => {
    const blank = { kind: "insert" as const, baseText: "c", baseOccurrence: 0, newText: "" };
    expect(applyItems(base, [blank, ...only(items, "delete")]).markdown.split(/\n+/).filter(Boolean)).toEqual(["intro", "a ^x", "c", "d"]);
  });

  it("without an id, or with another one than it had, is stored without a mark", () => {
    const stored = (from: string, to: string) => {
      const added = only(proposeItems(from, to), "insert");
      expect(added).toHaveLength(1);
      return decodeUnit(added[0]!.kind === "delete" ? "" : added[0]!.newText).moved;
    };
    expect(stored("a long line of words\n\nb\n\nc\n", "b\n\nc\n\na long line of words\n")).toBe(0);
    expect(stored("a long line of words ^x\n\nb\n\nc\n", "b\n\nc\n\na long line of words ^y\n")).toBe(0);
    expect(stored("a long line of words ^x\n\nb\n\nc\n", "b\n\nc\n\na long line of words ^x\n")).toBe(1);
  });
});

describe("the person's ^id on a paragraph the proposal turns into code, a formula or a table", () => {
  const accept = (proposed: string, idSuffix: string, indent = "") => {
    const base = doc("one", `${indent}const x = 1`, "three");
    const note = base.replace("x = 1", `x = 1${idSuffix}`);
    const chosen = proposeItems(base, doc("one", proposed, "three")).map((item, seq) => ({ ...item, seq }));
    const judged = judgeOnNote(base, note, [], chosen);
    if (judged.asLeft) throw new Error("the note was edited");
    expect(judged.missing).toEqual([]);
    return applyItems(note, judged.items).markdown;
  };

  it.each([
    ["a code fence", "```js\nconst x = 2\n```"],
    ["a tilde fence", "~~~\nconst x = 2\n~~~"],
    ["a formula", "$$\nx = 2\n$$"],
    ["a table", "| x |\n| - |\n| 2 |"],
    ["a table without outer pipes", "x | y\n--|--\n2 | 3"],
    ["a quoted fence", "> ```\n> x = 2\n> ```"],
    ["indented code", "    const x = 2"],
  ])("writes the id on its own line after %s", (_name, proposed) => {
    for (const suffix of [" ^abc123", "\n^abc123"]) {
      expect(accept(proposed, suffix), JSON.stringify(suffix)).toBe(doc("one", proposed, "^abc123", "three"));
    }
  });

  it("keeps the id at the end of the line after plain words", () => {
    expect(accept("const x = 2", " ^abc123")).toBe(doc("one", "const x = 2 ^abc123", "three"));
  });
});

describe("a note with nothing in it", () => {
  const add = (newText: string) => ({ kind: "insert" as const, baseText: "", baseOccurrence: 0, newText });

  it("ends with one line break after the last paragraph added, with its own separator or a blank line between", () => {
    expect(applyItems("", [add("one")]).markdown).toBe("one\n");
    expect(applyItems("", [add("one\n\n")]).markdown).toBe("one\n");
    expect(applyItems("", [add("- one\n"), add("- two")]).markdown).toBe("- one\n- two\n");
    expect(applyItems("", [add("one"), add("two")]).markdown).toBe("one\n\ntwo\n");
    expect(applyItems("\n\n", []).markdown).toBe("\n\n");
  });
});

describe("added paragraphs beside a text line the note keeps lazy", () => {
  it("does not lend that licence to a paragraph added at the start or after another one", () => {
    const add = (baseText: string, newText: string) => ({ kind: "insert" as const, baseText, baseOccurrence: 0, newText });
    const base = "- a\nlazy\n\n- b\n";
    expect(applyItems(base, [add("- b", "new")]).markdown).toBe("- a\nlazy\n\n- b\n\nnew\n");
    expect(applyItems(base, [add("", "- x\n"), add("", "new\n\n")]).markdown).toBe("- x\n\nnew\n\n- a\nlazy\n\n- b\n");
  });
});

describe("a moved paragraph in a note the person edited since: whether its old place is still there", () => {
  type Item = ReturnType<typeof proposeItems>[number];
  const plan = (base: string, proposed: string) => {
    const items = proposeItems(base, proposed).map((item, seq) => ({ ...item, seq }));
    const of = (kind: Item["kind"]) => items.find((i) => i.kind === kind)!;
    return { remove: of("delete"), add: of("insert"), change: of("replace") };
  };
  const base = doc("intro", "a ^x", "b", "c");
  const { remove, add, change } = plan(base, doc("INTRO", "b", "c", "a ^x"));
  type Chosen = Parameters<typeof judgeOnNote>[3];
  /** The note after `chosen` is accepted, `done` having been accepted before. */
  const accept = (note: string, done: Chosen, chosen: Chosen, from = base) => {
    const judged = judgeOnNote(from, note, done, chosen);
    if (judged.asLeft) throw new Error("the note was edited");
    // what is handed on is settled: no move mark left to be judged a second time
    for (const item of judged.items) if (item.kind !== "delete") expect(item.newText).not.toContain("\u2064");
    return applyItems(note, judged.items).markdown;
  };
  const edited = doc("intro", "a ^x", "b", "c mine");

  it("is there: the new place goes without the id", () => {
    expect(accept(edited, [], [add])).toBe(doc("intro", "a ^x", "b", "c mine", "a"));
  });

  it("was rewritten by the person: still there", () => {
    const note = doc("intro", "a, my words ^x", "b", "c");
    expect(accept(note, [], [remove, add])).toBe(doc("intro", "a, my words ^x", "b", "c", "a"));
  });

  it("is taken out in the same accept, or was earlier: the new place has the id", () => {
    expect(accept(edited, [], [remove, add])).toBe(doc("intro", "b", "c mine", "a ^x"));
    expect(accept(doc("intro", "b", "c mine"), [remove], [add])).toBe(doc("intro", "b", "c mine", "a ^x"));
    // the person wrote that paragraph again after it was taken out
    expect(accept(edited, [remove], [add])).toBe(doc("intro", "a ^x", "b", "c mine", "a ^x"));
  });

  it("was removed by the person: the new place has the id", () => {
    expect(accept(doc("intro", "b", "c", "mine"), [], [add])).toBe(doc("intro", "b", "c", "a ^x", "mine"));
  });

  it("was removed, and another paragraph with the same id is its own place: the new place has the id", () => {
    const twice = doc("intro", "alpha words ^x", "other text ^x", "third one", "last one");
    const moved = plan(twice, doc("INTRO", "other text ^x", "third one", "last one", "alpha words ^x"));
    expect(accept(doc("intro", "other text ^x", "third one", "last one mine"), [], [moved.add], twice))
      .toBe(doc("intro", "other text ^x", "third one", "last one mine", "alpha words ^x"));
  });

  it("is not looked for without a move mark: an added paragraph keeps the id it was written with", () => {
    const written = { kind: "insert" as const, baseText: "c", baseOccurrence: 0, newText: "new ^x", seq: 9 };
    expect(accept(doc("intro", "a, my words ^x", "b", "c"), [], [written])).toBe(doc("intro", "a, my words ^x", "b", "c", "new ^x"));
  });

  it("an accepted new place gets its id only once the old place is gone", () => {
    const note = (old: string[]) => doc("intro", ...old, "b", "c mine", "a");
    expect(accept(note(["a ^x"]), [add], [change])).toBe(doc("INTRO", "a ^x", "b", "c mine", "a"));
    expect(accept(note(["a ^x"]), [add], [remove])).toBe(doc("intro", "b", "c mine", "a ^x"));
  });

  it("a paragraph added at the very start goes there", () => {
    const insert = proposeItems(doc("one", "two"), doc("zero", "one", "two")).map((item) => ({ ...item, seq: 0 }));
    expect(accept(doc("one", "two mine"), [], insert, doc("one", "two"))).toBe(doc("zero", "one", "two mine"));
  });
});

describe("the gap between two paragraphs once items are made", () => {
  const item = (kind: "insert" | "replace", baseText: string, newText: string, seq = 0) =>
    ({ kind, baseText, baseOccurrence: 0, newText, seq });
  const gone = (baseText: string) => ({ kind: "delete" as const, baseText, baseOccurrence: 0 });

  it("is the note's own only between two untouched neighbours; otherwise a blank line, in the note's line ending", () => {
    for (const eol of ["\n", "\r\n"]) {
      const text = (s: string) => s.replace(/\n/g, eol);
      // the paragraph between is gone
      expect(applyItems(text("- a\n- b\n\npara\n"), [gone("- b")]).markdown).toBe(text("- a\n\npara\n"));
      // the next one was rewritten
      expect(applyItems(text("- a\n- b\n"), [item("replace", "- b", "words")]).markdown).toBe(text("- a\n\nwords\n"));
    }
  });

  it("lets an added text line follow a list item under which the note already runs one", () => {
    expect(applyItems("- a\nlazy\n", [item("insert", "- a", "new\n")]).markdown).toBe("- a\nnew\n\nlazy\n");
  });

  it("takes a separator brought for the note's last paragraph only after that one", () => {
    expect(applyItems("- a\n- b\n", [item("insert", "- a", "\n\n- x")]).markdown).toBe("- a\n- x\n- b\n");
  });

  it("a paragraph whose anchor the person removed goes to the start of the note", () => {
    const judged = judgeOnNote(doc("one", "two"), doc("two", "mine"), [], [item("insert", "one", "new")]);
    if (judged.asLeft) throw new Error("the note was edited");
    expect(applyItems(doc("two", "mine"), judged.items).markdown).toBe(doc("new", "two", "mine"));
  });

  it("an insert after the old place of a moved paragraph does not count as taking it out", () => {
    const base = doc("intro", "a ^x", "b", "c");
    const move = proposeItems(base, doc("intro", "b", "c", "a ^x")).filter((i) => i.kind === "insert").map((i) => ({ ...i, seq: 1 }));
    const beside = item("insert", "a ^x", "beside");
    const note = (...after: string[]) => doc("intro", "a ^x", ...after, "b", "c mine");
    for (const [from, done, chosen] of [[note("beside"), [beside], move], [note(), [], [beside, ...move]]] as const) {
      const judged = judgeOnNote(base, from, done, chosen);
      if (judged.asLeft) throw new Error("the note was edited");
      expect(applyItems(from, judged.items).markdown).toBe(doc("intro", "a ^x", "beside", "b", "c mine", "a"));
    }
  });
});

// Issue #4054: a note with two paragraphs that read the same once one has no `^id`.
describe("the old place of a moved paragraph after the person changed it", () => {
  const base = doc("y", "> q", "y ^aa");
  const [remove, add] = proposeItems(base, doc("y ^aa", "y", "> q")).map((item, seq) => ({ ...item, seq }));
  type Item = NonNullable<typeof add>;
  /** Accepts one place after another, as the card does. */
  const accept = (from: string, items: readonly Item[]) => {
    let note = from;
    const done: Item[] = [];
    const missing: string[] = [];
    for (const item of items) {
      const judged = judgeOnNote(base, note, done, [item]);
      if (!judged.asLeft && judged.missing.length > 0) { missing.push(item.kind); continue; }
      note = judged.asLeft ? applyItems(base, [...done, item].sort((a, b) => a.seq - b.seq)).markdown : applyItems(note, judged.items).markdown;
      done.push(item);
    }
    return { note, missing };
  };

  it.each(["mine", "mine ^aa", ""])("deleting it (rewritten as %j) does not take out the paragraph just moved", (mine) => {
    const from = mine === "" ? doc("y", "> q") : doc("y", "> q", mine);
    const moved = mine === "mine ^aa" ? "y" : "y ^aa"; // an id names one block
    const expected = mine === "" ? doc(moved, "y", "> q") : doc(moved, "y", "> q", mine);
    for (const order of [[add!, remove!], [remove!, add!]]) {
      expect(accept(from, order)).toEqual({ note: expected, missing: ["delete"] });
    }
  });

  // The note reads the same either way round here; only its order says which paragraph is the copy.
  it("the other paragraph that reads like the copy was removed: the old place is still found", () => {
    const from = doc("y", "y ^aa");
    const [gone, moved] = proposeItems(from, doc("y ^aa", "y")).map((item, seq) => ({ ...item, seq }));
    let note = doc("y ^aa"); // the person removed the first "y"
    const inserted = judgeOnNote(from, note, [], [moved!]);
    note = inserted.asLeft ? note : applyItems(note, inserted.items).markdown;
    const removed = judgeOnNote(from, note, [moved!], [gone!]);
    expect(removed).toMatchObject({ missing: [] });
    expect(removed.asLeft ? note : applyItems(note, removed.items).markdown).toBe(doc("y ^aa"));
  });

  it("the person removed the old place: the new one has the id and deleting is not done through it", () => {
    const from = doc("a", "y ^aa");
    const [gone, moved] = proposeItems(from, doc("y ^aa", "a")).map((item, seq) => ({ ...item, seq }));
    const inserted = judgeOnNote(from, doc("a"), [], [moved!]);
    const note = inserted.asLeft ? "" : applyItems(doc("a"), inserted.items).markdown;
    expect(note).toBe(doc("y ^aa", "a"));
    expect(judgeOnNote(from, note, [moved!], [gone!])).toMatchObject({ items: expect.not.arrayContaining([expect.objectContaining({ kind: "delete" })]), missing: [0] });
  });

  it("an added paragraph is not taken out for one the person removed that read the same", () => {
    const from = doc("a", "y", "y", "a");
    const [gone, added] = proposeItems(from, doc("a", "y", "a", "y")).map((item, seq) => ({ ...item, seq }));
    const inserted = judgeOnNote(from, doc("> q"), [], [added!]);
    const note = inserted.asLeft ? "" : applyItems(doc("> q"), inserted.items).markdown;
    expect(note).toBe(doc("> q", "a"));
    expect(judgeOnNote(from, note, [added!], [gone!])).toMatchObject({ missing: [0] });
  });

  it("an ^id the person took off an added paragraph that had not moved stays off", () => {
    const [rewrite, added] = proposeItems(doc("p"), doc("P2", "z ^k")).map((item, seq) => ({ ...item, seq }));
    const judged = judgeOnNote(doc("p"), doc("p", "z"), [added!], [rewrite!]);
    expect(judged.asLeft ? "" : applyItems(doc("p", "z"), judged.items).markdown).toBe(doc("P2", "z"));
  });

  /** Accepts the suggestion's items one by one into a note the person changed first. */
  const acceptInto = (from: string, proposed: string, mine: string, order: readonly number[]) => {
    const items = proposeItems(from, proposed).map((item, seq) => ({ ...item, seq }));
    let note = mine;
    const done: typeof items = [];
    for (const k of order) {
      const judged = judgeOnNote(from, note, done, [items[k]!]);
      if (!judged.asLeft && judged.missing.length > 0) continue;
      note = judged.asLeft ? applyItems(from, [...done, items[k]!].sort((a, b) => a.seq - b.seq)).markdown : applyItems(note, judged.items).markdown;
      done.push(items[k]!);
    }
    return note;
  };

  it("a copy the note has nowhere without its ^id is not read that way", () => {
    expect(acceptInto("## h\ny ^aa\n", "y ^aa\n## h\n", "\n", [1, 0])).toBe("y ^aa\n");
  });

  it("a copy whose old place is taken out keeps its ^id, beside one that reads like it without", () => {
    const from = doc("z ^aa", "## h", "z ^aa");
    const proposed = doc("z ^aa", "z ^aa", "- k", "## h");
    expect(acceptInto(from, proposed, doc("z", "## h", "z ^aa"), [0, 1, 2])).toBe(doc("z", "z ^aa", "- k", "## h"));
  });

  it("the person took its ^id off: the new place keeps it", () => {
    const from = doc("y", "> q", "y");
    expect(accept(from, [add!]).note).toBe(doc("y ^aa", "y", "> q", "y"));
    expect(accept(from, [add!, remove!])).toEqual({ note: doc("y ^aa", "y", "> q"), missing: [] });
  });
});
