// A sentence of the info panel's 「有關」: plain words and names that can be pressed.
import { getLocale, t } from "./i18n";

type NoteLinePart = string | { text: string; run: () => void };
export type NoteLine = NoteLinePart[];

/** `template` is a translation key with one `{slot}`: the slot becomes `parts`, so the translator decides where the
 *  names go. */
export function fillLine(template: string, parts: NoteLine): NoteLine {
  const [before = "", after = ""] = t(template).split(/\{\w+\}/);
  return [before, ...parts, after].filter((part) => part !== "");
}

/** Names joined the way the language lists things (「A、B和C」, "A, B, and C"). */
export function listLine(parts: readonly Exclude<NoteLinePart, string>[]): NoteLine {
  let next = 0;
  return new Intl.ListFormat(getLocale(), { type: "conjunction" })
    .formatToParts(parts.map((part) => part.text))
    .map((piece) => (piece.type === "element" ? parts[next++]! : piece.value));
}
