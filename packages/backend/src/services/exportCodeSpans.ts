// Where code is in a note, for the export's link rewrites (exportZip.ts) and their reading back (vaultPath.ts): the spans of
//   /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)/gm
// found in time in line with the length. As a regex, a run of n backticks that nothing closes was
// tried at every length from every position (80,000 backticks: seconds, with the server blocked).
// The answer is that expression's, not CommonMark's (@onden/markdown fences.ts reads fences
// differently), so what an export rewrites does not change. exportCodeSpans.test.ts compares the two.

const CANDIDATE = /`+|^~~~/gm;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/** The `[start, end)` of each fenced block and inline code span, in order. */
export function codeSpans(markdown: string): Array<[number, number]> {
  // Where the backtick runs of each length start. An inline span closes at a later run of exactly its length.
  const runs = new Map<number, number[]>();
  for (const m of markdown.matchAll(/`+/g)) {
    const starts = runs.get(m[0].length);
    if (starts) starts.push(m.index);
    else runs.set(m[0].length, [m.index]);
  }
  const passed = new Map<number, number>(); // per length, the runs already behind the search
  const lastNewline = markdown.lastIndexOf("\n");
  const spans: Array<[number, number]> = [];
  const candidate = new RegExp(CANDIDATE);
  for (let m = candidate.exec(markdown); m; m = candidate.exec(markdown)) {
    const at = m.index;
    // The three marks a fence here would open with ("" for a run too short to be one).
    const mark = m[0].length >= 3 ? m[0][0]!.repeat(3) : "";
    // A fence: three marks that start a line, with a line after them. It runs to a line that starts with them, or to the end.
    if (mark && (at === 0 || LINE_BREAK.test(markdown[at - 1]!)) && lastNewline >= at + 3) {
      const close = new RegExp(`^${mark}[^\\n]*`, "gm");
      close.lastIndex = markdown.indexOf("\n", at + 3) + 1;
      const end = close.exec(markdown) ? close.lastIndex : markdown.length;
      spans.push([at, end]);
      candidate.lastIndex = end;
      continue;
    }
    if (m[0][0] !== "`") continue;
    // An inline span: the longest tail of this run that has a later run of the same length.
    for (let length = m[0].length; length > 0; length--) {
      const starts = runs.get(length);
      if (!starts || starts[starts.length - 1]! <= at) continue;
      let next = passed.get(length) ?? 0;
      while (starts[next]! <= at) next++;
      passed.set(length, next);
      const end = starts[next]! + length;
      spans.push([at + m[0].length - length, end]);
      candidate.lastIndex = end;
      break;
    }
  }
  return spans;
}

/** `fn` over the text between code, which is quoted as written: a code
 *  sample showing a link is not a link to rewrite. */
export function mapOutsideCode(markdown: string, fn: (text: string) => string): string {
  let out = "";
  let at = 0;
  for (const [start, end] of codeSpans(markdown)) {
    out += fn(markdown.slice(at, start)) + markdown.slice(start, end);
    at = end;
  }
  return out + fn(markdown.slice(at));
}
