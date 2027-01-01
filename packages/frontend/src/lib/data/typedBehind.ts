// A change typed on a text the note's record has moved on from, moved onto the record's own text. An editor is behind for a moment
// where it shows the note's row and the record already holds the server's merge, or words an earlier page left.
//
//   const { edit, behind } = typedBehind(null, before, after, truth);   // the editor went from `before` to `after`; the record holds `truth`
//   const next = typedBehind(behind, after, later, truthNow);           // the next key, while the editor still shows its own text
//
// What was typed inside a line goes where that line is now. A line typed between two others stays one line: it never lands in the
// middle of another. To see lines as lines, the last one is given its line break too while the change is worked out, and the edit
// that comes back is one on `truth` as it is.

import { ChangeSet, Text } from "@codemirror/state";
import { linesInOrder } from "@onden/markdown/line-align";
import { changedSpan } from "../changedSpan";

/** Where the editor is: it shows `at`, the record holds `to`. `by` is the way from one to the other, carried from key to key and
 *  not found anew: a difference would take in what was typed on the same line, and a letter taken back would stay. */
export type Behind = { at: string; to: string; by: ChangeSet };

type Spec = { from: number; to: number; insert: string };

const textOf = (value: string) => Text.of(value.split("\n"));

/** The way from one text to another, line by line: what both have stays, and is not taken for typed again. */
function lineSpecs(from: string, to: string, start = 0): Spec[] {
  const split = (text: string) => text.split(/(?<=\n)/);
  const a = split(from), b = split(to);
  const specs: Spec[] = [];
  let i = 0, j = 0, at = start;
  for (const [nextI, nextJ] of [...linesInOrder(a, b), [a.length, b.length] as const]) {
    const gone = a.slice(i, nextI).join(""), came = b.slice(j, nextJ).join("");
    if (gone !== came) {
      const span = changedSpan(gone, came);
      specs.push({ from: at + span.from, to: at + span.to, insert: span.insert });
    }
    at += gone.length + (a[nextI]?.length ?? 0);
    i = nextI + 1; j = nextJ + 1;
  }
  return specs;
}
const way = (from: string, to: string): ChangeSet => ChangeSet.of(lineSpecs(from, to), from.length);

const specsOf = (changes: ChangeSet): Spec[] => {
  const specs: Spec[] = [];
  changes.iterChanges((from, to, _from, _to, insert) => { specs.push({ from, to, insert: insert.toString() }); });
  return specs;
};
/** The text with a line break after its last line as well. An empty one has no line: the first words typed there are a new one. */
const allLines = (text: string): string => text && `${text}\n`;
const startsLine = (text: string, at: number): boolean => at === 0 || text[at - 1] === "\n";

/** `by`, where it takes every whole line `change` adds to between two lines of `to`. Where it would take one into a line (several
 *  lines were written over in one piece), it is made again from the parts before and after each added line. */
function betweenLines(by: ChangeSet, change: ChangeSet, from: string, to: string): ChangeSet {
  const added = specsOf(change).filter((s) => s.from === s.to && s.insert.endsWith("\n") && startsLine(from, s.from)).map((s) => s.from);
  const lands = added.map((at) => specsOf(ChangeSet.of({ from: at, insert: "\n" }, from.length).map(by))[0]!.from);
  if (lands.every((at) => startsLine(to, at))) return by;
  const specs: Spec[] = [];
  let a = 0, b = 0;
  added.forEach((at, i) => {
    const land = startsLine(to, lands[i]!) ? lands[i]! : to.indexOf("\n", lands[i]!) + 1;
    specs.push(...lineSpecs(from.slice(a, at), to.slice(b, land), a));
    a = at; b = land;
  });
  return ChangeSet.of([...specs, ...lineSpecs(from.slice(a), to.slice(b), a)], from.length);
}

/** `changes` of `allLines(text)`, as changes of `text` that make the text their result is `allLines` of. */
function onText(changes: ChangeSet, text: string): ChangeSet {
  const end = allLines(text).length;
  return ChangeSet.of(specsOf(changes).map(({ from, to, insert }) => {
    if (to < end) return { from, to, insert };
    if (from === end) return { from: text.length, to: text.length, insert: `${text && "\n"}${insert.slice(0, -1)}` };
    return insert ? { from, to: text.length, insert: insert.slice(0, -1) } : { from: Math.max(0, from - 1), to: text.length, insert };
  }), text.length);
}

/** `edit` is to be made on `truth`. Hand `behind` to the next call: it is used if that one goes on from `after`. */
export function typedBehind(behind: Behind | null, before: string, after: string, truth: string): { edit: ChangeSet; behind: Behind } {
  const from = allLines(before), to = allLines(truth);
  const change = way(from, allLines(after));
  const carried = behind?.at !== before ? way(from, to)
    : behind.to === truth ? behind.by
    : behind.by.compose(way(allLines(behind.to), to));
  const by = betweenLines(carried, change, from, to);
  const moved = change.map(by);
  const made = moved.apply(textOf(to)).toString();
  const text = made.endsWith("\n") ? made.slice(0, -1) : made;
  // (the last line deleted here and written on there leaves no line break after what was written; one empty line is an empty text)
  const ending = way(made, allLines(text));
  return { edit: onText(moved.compose(ending), truth), behind: { at: after, to: text, by: by.map(change, true).compose(ending) } };
}
