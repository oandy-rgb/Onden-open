// A `]` that no `[` can take, read without looking back for one.
//
// At every `]`, micromark's label end and GFM's footnote call walk back over the whole text so far, looking for the `[`
// or `![` that opened it. With none there, each `]` read everything before it: 40,000 of them stopped a parse for
// seconds (#3255). Both live in dependencies, so this rule runs before them instead: it keeps the openers seen so far
// (each event is looked at once), and when none can take a `]` it reads the run of `]` as the text both rules would
// have left. Otherwise it declines and they run as before.

import type { Processor } from "unified";
import type { Event, Extension, State, Token, TokenizeContext, Tokenizer } from "micromark-util-types";

const CLOSE = 93; // ]

type Seen = { events: Event[]; openers: { at: number; token: Token & { _balanced?: boolean } }[] };

/** Whether a `[` or `![` before here could still take a `]`. It may say yes when none can, never the other way round. */
function hasOpener(context: TokenizeContext, seen: Seen): boolean {
  const { events } = context;
  // Events are appended, and a tail of them is rewritten when a construct fails or a link forms: go on from the part
  // that is still as it was read.
  let kept = Math.min(events.length, seen.events.length);
  while (kept > 0 && events[kept - 1] !== seen.events[kept - 1]) kept--;
  seen.events.length = kept;
  while (seen.openers.length > 0 && seen.openers[seen.openers.length - 1]!.at >= kept) seen.openers.pop();
  for (let at = kept; at < events.length; at++) {
    const [kind, token] = events[at]!;
    seen.events.push(events[at]!);
    if (kind === "enter" && (token.type === "labelLink" || token.type === "labelImage")) seen.openers.push({ at, token });
  }
  // A `![` that was refused once can still start a footnote call (`![^a]`), where the text defines footnotes.
  const footnotes = ((context.parser as { gfmFootnotes?: string[] }).gfmFootnotes?.length ?? 0) > 0;
  while (seen.openers.length > 0) {
    const { at, token } = seen.openers[seen.openers.length - 1]!;
    // A link that formed took its opener out of the events; a refused one stays, marked balanced for good.
    if (events[at]![1] === token && (!token._balanced || (footnotes && token.type === "labelImage"))) return true;
    seen.openers.pop();
  }
  return false;
}

function linearBracketsSyntax(): Extension {
  const read = new WeakMap<TokenizeContext, Seen>();
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const context = this;
    const run: State = (code) => {
      if (code === CLOSE) {
        effects.consume(code);
        return run;
      }
      effects.exit("data");
      return ok(code);
    };
    return (code) => {
      let seen = read.get(context);
      if (!seen) read.set(context, seen = { events: [], openers: [] });
      if (hasOpener(context, seen)) return nok(code);
      effects.enter("data");
      return run(code);
    };
  };
  return { text: { [CLOSE]: { name: "unopenedLabelEnd", tokenize } } };
}

/** `.use(remarkLinearBrackets)` on every parser here; takes no options and changes no output. */
export function remarkLinearBrackets(this: Processor): void {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(linearBracketsSyntax());
}
