// Two people typing into the same note, as the editor does it: the screen shows the draft with the typed text in it, and the
// autosave sends the WHOLE draft with the base it grew from (client.ts `saveBody`). The server merges drafts that grew from the
// same base (services/eventLog/bodyMerge.ts); each device then shows what the server answered or what a pull brought.
import type { SimClient } from "./client.js";
import type { Fate } from "./server.js";
import { splitBody } from "./ops.js";

/** Where in the note the person puts the cursor before typing. */
export type CaretAt =
  | { line: number; at: "end" } // after the last character of line `line` (counted from 0; past the last line = the last line)
  | { line: number; at: "newLine" } // on a new line under line `line`
  | { line: number; at: "middle" }; // inside line `line`, near its middle, but never inside a word typed earlier (【…】)

const lineIndex = (lines: string[], line: number): number => (lines.length === 0 ? 0 : Math.min(line, lines.length - 1));

/** What the note reads after `text` is typed at `caret` into `draft`. */
export function typed(draft: string, caret: CaretAt, text: string): string {
  const lines = splitBody(draft);
  if (lines.length === 0) return text;
  const i = lineIndex(lines, caret.line);
  if (caret.at === "end") lines[i] = lines[i] + text;
  else if (caret.at === "middle") { const at = middleOf(lines[i]!); lines[i] = lines[i]!.slice(0, at) + text + lines[i]!.slice(at); }
  else lines.splice(i + 1, 0, text);
  return lines.join("\n");
}

/** The caret position nearest the middle of `line` that is not inside a typed word (between 【 and 】): a word is
 *  checked whole, so typing must not split one. Ties go to the later position. */
function middleOf(line: string): number {
  let best = line.length, depth = 0;
  for (let at = 0; at <= line.length; at++) {
    if (depth === 0 && Math.abs(at - line.length / 2) <= Math.abs(best - line.length / 2)) best = at;
    if (line[at] === "【") depth++;
    else if (line[at] === "】") depth--;
  }
  return best;
}

/** `client` types `text` at `caret` of note `id` and the autosave fires (the person's screen already shows it). */
export async function typeInto(client: SimClient, id: string, caret: CaretAt, text: string, fate: Fate = "deliver"): Promise<void> {
  await client.saveBody(id, typed(client.textOf(id).draft, caret, text), fate);
}

/** Pull until `done()` holds, at most `rounds` times: "it shows up in the end", with no clock in it. Returns whether it held. */
export async function pullUntil(client: SimClient, done: () => boolean, rounds = 5): Promise<boolean> {
  for (let i = 0; i < rounds && !done(); i++) await client.pull();
  return done();
}

export const countOf = (text: string, part: string): number => (part === "" ? 0 : text.split(part).length - 1);
