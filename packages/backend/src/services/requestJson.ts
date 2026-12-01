// The one place a request body becomes a value. Two bodies that JSON.parse reads the same can still mean different things to
// whoever else reads the text (a proxy, a log, a second parser): `{"role":"viewer","role":"owner"}` keeps the LAST key under
// JSON.parse, and `Role`/`role` are one key to a case-insensitive reader. A body with either, in any object at any depth, is
// refused rather than guessed at.
import { CodedStatusError } from "../statusError.js";

/** 400 `ambiguous_json`. Fixed code and message: the refusal never echoes the key or any other part of the body. */
export class AmbiguousJsonError extends CodedStatusError {
  constructor() {
    super(400, "ambiguous_json", "the request body names the same field twice");
  }
}

/** Whether some object in `text` (which must already be valid JSON) has two keys equal after lower-casing.
 *  One pass over the characters with an explicit stack (no recursion, so depth costs memory, not call stack); a Set of
 *  folded keys is kept only for the objects currently open, and a string without a backslash is compared as sliced. */
function hasAmbiguousKeys(text: string): boolean {
  // One entry per open container: its key set for an object, null for an array.
  const open: (Set<string> | null)[] = [];
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x7b /* { */) open.push(new Set());
    else if (ch === 0x5b /* [ */) open.push(null);
    else if (ch === 0x7d /* } */ || ch === 0x5d /* ] */) open.pop();
    else if (ch === 0x22 /* " */) {
      let end = i + 1;
      let escaped = false;
      for (; end < n; end++) {
        const c = text.charCodeAt(end);
        if (c === 0x5c) { escaped = true; end++; } else if (c === 0x22) break;
      }
      const keys = open[open.length - 1];
      // A string is a key when it sits directly in an object and a ":" follows it (whitespace aside).
      if (keys) {
        let after = end + 1;
        while (after < n && isSpace(text.charCodeAt(after))) after++;
        if (text.charCodeAt(after) === 0x3a /* : */) {
          const raw = text.slice(i, end + 1);
          const folded = (escaped ? (JSON.parse(raw) as string) : raw.slice(1, -1)).toLowerCase();
          if (keys.has(folded)) return true;
          keys.add(folded);
        }
      }
      i = end;
    }
  }
  return false;
}

const isSpace = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

/** JSON.parse that refuses an ambiguous body (AmbiguousJsonError). Malformed JSON still throws the SyntaxError (a 400 in httpError). */
export function parseUnambiguousJson(text: string): unknown {
  const value = JSON.parse(text);
  if (hasAmbiguousKeys(text)) throw new AmbiguousJsonError();
  return value;
}
