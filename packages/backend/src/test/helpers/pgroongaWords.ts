// What the pgroonga index reliably finds, for the tests that ask it: runs of Han characters, and Latin words or numbers that stand
// alone (its tokenizer keeps a run of letters and digits as one token, so a piece of a longer word is not found). Other
// scripts, accents, Bopomofo, emoji and punctuation depend on the tokenizer (the findings in searchUnicode.integration.property.test.ts).

const WORD_CHAR = /^(?!\p{Script=Han})[\p{L}\p{N}\p{M}]$/u;
export const NOT_WORD = /[^\p{L}\p{N}\p{M}]+/u;

/** `text` with every character pgroonga keeps inside a word as one Unicode calls a letter or mark. That is one so far: the Bopomofo
 *  neutral tone ˙ (U+02D9), a symbol to Unicode where the other tones ˊ ˇ ˋ are letters. textSearch.ts finds one and two letters as
 *  substrings, and a word with ˙ typed right after it; a word of three or more letters that ˙ joins to more letters is one longer word
 *  to pgroonga. One character for one: positions stay. */
export const asPgroongaReads = (text: string): string => text.replaceAll("\u02D9", "\u0307");

/** Whether `piece`, taken from `source`, is something pgroonga finds: Han only, or a whole Latin word or number. */
export function typable(piece: string, source = ""): boolean {
  if (/^\p{Script=Han}+$/u.test(piece)) return true;
  if (!/^[A-Za-z0-9]+$/.test(piece)) return false;
  const text = asPgroongaReads(source), at = text.indexOf(piece);
  const before = [...text.slice(0, Math.max(0, at))].at(-1) ?? "", after = [...text.slice(at + piece.length)][0] ?? "";
  return at < 0 || !(WORD_CHAR.test(before) || WORD_CHAR.test(after));
}
