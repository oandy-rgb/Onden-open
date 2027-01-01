// A BODY_CONFLICT event (backend services/eventLog/bodyMerge.ts): two writers
// changed the same lines of a note differently. The note kept `incoming` (the
// later save); `current` is the other writer's text, which the merge left out.

export type BodyConflictRegion = {
  base: string;
  incoming: string;
  current: string;
  /** The note's line before and after `incoming` when it was saved ("" at an edge). */
  before: string;
  after: string;
};

export type BodyConflictPayload = {
  conflicts: BodyConflictRegion[];
  conflict_count: number;
  /** Too large to keep in the event: compare in version history instead. */
  truncated?: true;
};

export type BodyConflictChoice = "other" | "both";

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  // the empty text stands everywhere: indexOf never answers -1 for it, and the loop would not end
  if (needle === "") return found;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/** The kept text without its final line breaks: what is still in the note after
 *  someone typed on at the end of its last line. */
const withoutFinalBreaks = (text: string) => text.replace(/\n+$/, "");

const startsLine = (body: string, at: number) => at === 0 || body[at - 1] === "\n";

/** Whether body[from, to) reads as the kept line typed on at one end: it opens
 *  or closes its line, next to a line that surrounded it. A blank line or the
 *  note's edge says little about which line this is, so then both sides must
 *  match. The same words found anywhere else are not the kept line. */
function typedOn(body: string, from: number, to: number, { before, after }: BodyConflictRegion): boolean {
  const lineStart = body.lastIndexOf("\n", from - 1) + 1;
  const newline = body.indexOf("\n", to);
  const next = newline === -1 ? body.length : newline + 1;
  if (from !== lineStart && to !== (newline === -1 ? body.length : newline)) return false;
  const above = lineStart - before.length;
  const below = next + after.length;
  const isAbove = before === "" ? lineStart === 0 : above >= 0 && startsLine(body, above) && body.startsWith(before, above);
  const isBelow = after === "" ? next === body.length : body.startsWith(after, next) && (after.endsWith("\n") || below === body.length || body[below] === "\n");
  return (isAbove && isBelow) || (isAbove && before.trim() !== "") || (isBelow && after.trim() !== "");
}

/** Where the kept text is in `body` now, as [from, to): between its surrounding
 *  lines; else typed on at one end (typedOn); else by itself when it
 *  occurs once. Null when it was edited away or is ambiguous. */
export function findKeptText(body: string, region: BodyConflictRegion): { from: number; to: number } | null {
  const { before, incoming, after } = region;
  const words = withoutFinalBreaks(incoming);
  const span = (from: number) => ({ from, to: from + (body.startsWith(incoming, from) ? incoming.length : words.length) });
  const needle = before + incoming + after;
  const placed = occurrences(body, needle).filter((at) =>
    (before !== "" || at === 0) && (after !== "" || at + needle.length === body.length));
  if (placed.length === 1) return span(placed[0]! + before.length);
  const typed = occurrences(body, words).filter((at) => typedOn(body, at, at + words.length, region));
  if (typed.length > 0) return typed.length === 1 ? span(typed[0]!) : null;
  const alone = incoming === "" ? [] : occurrences(body, incoming);
  return alone.length === 1 ? span(alone[0]!) : null;
}

/** Whether the kept text found at [from, to) is still whole lines, so that
 *  replacing it takes nothing written on them since. */
function standsAsLines(body: string, { from, to }: { from: number; to: number }, kept: string): boolean {
  return to - from === kept.length && startsLine(body, from) && (kept.endsWith("\n") || to === body.length || body[to] === "\n");
}

/** `body` with `text` on lines of its own, after the line `from` is on. */
function addedBelow(body: string, from: number, text: string): string {
  const newline = body.indexOf("\n", from);
  if (newline === -1) return `${body}\n${text}`;
  const rest = body.slice(newline + 1);
  const joint = rest !== "" && !text.endsWith("\n") ? "\n" : "";
  return body.slice(0, newline + 1) + text + joint + rest;
}

/** `body` with the conflict resolved: the other writer's text instead of the
 *  kept one, or both (kept first, the other on lines of its own below every
 *  line the kept text is on). Null when the kept text can't be found, or when
 *  replacing it would take words written on its lines since. */
export function resolveBodyConflict(body: string, region: BodyConflictRegion, choice: BodyConflictChoice): string | null {
  const kept = findKeptText(body, region);
  if (kept === null) return null;
  const { from, to } = kept;
  const { incoming, current } = region;
  // A deletion was kept: there is no kept line, the other text goes where it was.
  if (incoming === "") return body.slice(0, from) + current + body.slice(from);
  if (choice === "other") {
    return standsAsLines(body, kept, incoming) ? body.slice(0, from) + current + body.slice(to) : null;
  }
  return current === "" ? body : addedBelow(body, to - 1, current);
}

/** Whether a BODY_CONFLICT left out text this tab saved: the left-out
 *  (`current`) side of a region is in `ownSaved`, the text this tab last had
 *  the server accept. A payload too large to carry regions counts when the tab
 *  saved the note at all. The tab whose text won (`incoming`) is told by its
 *  own save's reply instead. */
export function leftOutOwnText(ownSaved: string | undefined, payload: BodyConflictPayload): boolean {
  if (ownSaved === undefined) return false;
  if (payload.truncated) return true;
  return payload.conflicts.some((r) => r.current.trim() !== "" && ownSaved.includes(r.current.replace(/\n$/, "")));
}
