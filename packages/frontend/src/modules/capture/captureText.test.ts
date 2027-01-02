import { describe, expect, it } from "vitest";
import { dictate, readCapture, withoutLink, type Dictated } from "./captureText";
import { fixedCase, seedFrom } from "../../test/helpers/propsConfig";

// A Friday.
const at = { today: "2026-10-30", nowTime: "09:00", locale: "en", tasksOn: true };

describe("reading a capture's words", () => {
  it("finds #tags, once each, and leaves the text alone", () => {
    const r = readCapture("read paper #school #school/ml", at);
    expect(r.tagPaths).toEqual(["school", "school/ml"]);
    expect(r.text).toBe("read paper #school #school/ml");
    expect(r.task).toBeNull();
  });

  it("finds [[note up to ]] or the end of the line", () => {
    expect(readCapture("idea for [[Data structures]] today", at).link).toEqual({ name: "Data structures", token: "[[Data structures]]" });
    expect(readCapture("idea\nfor [[Data structures", at).link).toEqual({ name: "Data structures", token: "[[Data structures" });
    expect(readCapture("trailing [[", at).link).toBeNull();
    expect(readCapture("closed [[]] empty", at).link).toBeNull();
    expect(readCapture("nothing here", at).link).toBeNull();
  });

  it("takes the token out of the text once it has been honoured", () => {
    expect(withoutLink("idea [[Data structures]] today", "[[Data structures]]")).toBe("idea today");
    expect(withoutLink("[[Data structures\nmore", "[[Data structures")).toBe("more");
  });

  it("a one-line day word with words is a task", () => {
    const r = readCapture("call dentist tomorrow", at);
    expect(r.task).toMatchObject({ title: "call dentist tomorrow", when_date: "2026-10-31" });
    expect(readCapture("hand in the report next friday", at).task?.when_date).toBe("2026-11-06");
  });

  it("a task keeps the whole sentence as its title; the date is only added to it", () => {
    const zh = { ...at, locale: "zh-TW" };
    for (const line of ["他說後天會到，我不信", "週一症候群好嚴重", "明天下午3點 交報告 #學校", "每週五倒垃圾"]) {
      expect(readCapture(line, zh).task?.title).toBe(line);
    }
    expect(readCapture("他說後天會到，我不信", zh).task?.when_date).toBe("2026-11-01");
    expect(readCapture("  call dentist tomorrow  ", at).task?.title).toBe("call dentist tomorrow");
  });

  it("a dated line too long for a task title stays a note", () => {
    expect(readCapture(`tomorrow ${"x".repeat(500)}`, at).task).toBeNull();
  });

  it("is not a task: no day, several lines, a [[note, no words, the module off", () => {
    expect(readCapture("call dentist", at).task).toBeNull();
    expect(readCapture("call dentist tomorrow\nand more", at).task).toBeNull();
    expect(readCapture("call dentist tomorrow [[People]]", at).task).toBeNull();
    expect(readCapture("tomorrow", at).task).toBeNull();
    expect(readCapture("call dentist tomorrow", { ...at, tasksOn: false }).task).toBeNull();
  });

  it("reads Chinese day words", () => {
    expect(readCapture("明天 交報告", { ...at, locale: "zh-TW" }).task).toMatchObject({ title: "明天 交報告", when_date: "2026-10-31" });
  });
});

// Typing, erasing, unfinished and finished words in any order, one edit (a run of
// typing or one erasure) at most between two results. The alphabet is small so
// typed and spoken words collide, and then no one can say which of two equal
// characters was typed: what is checked is the text left beside the new words,
// against every way the box reads as the unfinished words with typing beside them.
// Two edits that retype the unfinished words and erase the originals cannot be
// told from no edit by the text, so they are left out.
describe("dictating into a box that is being typed in", () => {
  type Char = { c: string; pending: boolean };
  const join = (chars: Char[]) => chars.map((x) => x.c).join("");

  /** Where `words` (perhaps after one space) stand in `text` with exactly `rest` around them, or null. */
  function beside(text: string, words: string, rest: string): [number, number] | null {
    for (const added of [words, ` ${words}`]) {
      for (let at = 0; at + added.length <= text.length; at++) {
        if (text.slice(at, at + added.length) === added && text.slice(0, at) + text.slice(at + added.length) === rest) return [at, at + added.length];
      }
    }
    return null;
  }

  /** What is left of `box` without the unfinished words, for each single insertion beside them that gives `box`. */
  function typedBeside(box: string, { text, from, to }: Dictated): string[] {
    const added = box.length - text.length;
    const left: string[] = [];
    for (let p = 0; added >= 0 && p <= text.length; p++) {
      if (box.slice(0, p) !== text.slice(0, p) || box.slice(p + added) !== text.slice(p) || (p > from && p < to)) continue;
      const at = p <= from ? from + added : from;
      left.push(box.slice(0, at) + box.slice(at + to - from));
    }
    return left;
  }

  function run(first: number) {
    for (let seed = first; seed < first + 3000; seed++) {
      let state = (seed % 2147483646) + 1;
      const below = (n: number) => (state = (state * 48271) % 2147483647) % n;
      const word = () => Array.from({ length: 1 + below(3) }, () => "我他ab "[below(5)]).join("").trim() || "我";
      let box: Char[] = [];
      let last: Dictated = { text: "", from: 0, to: 0 };
      let edit: "typed" | "erased" | null = null;
      const log: string[] = [];
      for (let step = 0; step < 14; step++) {
        const action: number = edit ? 2 + below(2) : below(4);
        if (action === 0) {
          const at = below(3) ? box.length : below(box.length + 1);
          box.splice(at, 0, ...[...word()].map((c) => ({ c, pending: false })));
          edit = "typed";
        } else if (action === 1) {
          box.splice(below(3) ? Math.max(0, box.length - 1) : below(box.length + 1), 1 + below(2));
          edit = "erased";
        } else {
          const words = word();
          const [finals, interim] = action === 2 ? ["", words] : [words, ""];
          const next = dictate(join(box), last, finals, interim);
          const unfinished = last.text.slice(last.from, last.to);
          const whole = box.filter((x) => x.pending).length === unfinished.length;
          const untouched = whole && box.map((x) => (x.pending ? "p" : "-")).join("").includes("p".repeat(unfinished.length));
          const kept = join(box.filter((x) => !x.pending));
          const readings = typedBeside(join(box), last);
          // Untouched: the old words must go. Typed into: they stay, or go if the text also reads as typed beside them.
          // Erased from: they stay. Erased beside them: either, the text may read two ways.
          const allowed = !unfinished ? [join(box)]
            : edit !== "erased" ? (untouched ? readings : [join(box), ...readings])
            : whole ? [join(box), kept]
            : [join(box)];
          const added = allowed.map((rest) => beside(next.text, words, rest)).find((found) => found !== null);
          expect(added, `DICTATION_SEED=${seed}: ${log.join(" | ")} -> ${next.text}`).toBeDefined();
          box = [...next.text].map((c, i) => ({ c, pending: i >= next.from && i < next.to }));
          last = next;
          edit = null;
        }
        log.push(`${action}:${join(box)}`);
      }
    }
  }

  it("never loses a typed character, nor leaves untouched unfinished words behind", () => {
    run(seedFrom("DICTATION_SEED"));
  });

  it.each([1, 555001, 90210077])("holds for the sequences from %i", (seed) => {
    run(fixedCase(seed, "sequences that typed the same characters beside the unfinished words"));
  });
});

describe("readCapture and a line it cannot read whole", () => {
  it("makes a task from a deadline alone", () => {
    const r = readCapture("1/5 前 交作業", at);
    expect(r.task?.deadline).toBeTruthy();
    expect(r.unread).toBeNull();
  });

  it.each(["明天 後天 開會", "每週一三五 健身", "明天 30分鐘後 出門"])("keeps %s a note and says what was not read", (line) => {
    const r = readCapture(line, at);
    expect(r.task).toBeNull();
    expect(r.unread).toBeTruthy();
  });
});
