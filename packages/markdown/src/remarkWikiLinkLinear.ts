// `[[target|alias]]` for every parser and renderer here: remark-wiki-link, with its micromark rule replaced.
// The library's rule reads from each `[[` to the next `|`, `]` or line end, so a long line of `[` or `[[a` that never
// closes was read once per `[[`: 40,000 characters stopped the server for about a minute (#3246). The library ships
// that rule inside a minified bundle, too large to patch, so it is written again here: same links, same tokens (the
// library still builds the tree from them), and each character read a bounded number of times.

import remarkWikiLink from "remark-wiki-link";
import type { Processor } from "unified";
import type { Code, Extension, State, TokenizeContext, Tokenizer } from "micromark-util-types";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    wikiLink: "wikiLink";
    wikiLinkMarker: "wikiLinkMarker";
    wikiLinkData: "wikiLinkData";
    wikiLinkTarget: "wikiLinkTarget";
    wikiLinkAliasMarker: "wikiLinkAliasMarker";
    wikiLinkAlias: "wikiLinkAlias";
  }
}

/** remark-wiki-link's options in every pipeline here, minus the link target (which does not change what is a link). */
const WIKILINK_SYNTAX = { aliasDivider: "|" } as const;

const [OPEN, CLOSE, DIVIDER] = [91, 93, 124]; // [ ] |
/** micromark's codes: under -2 a line ending, under 0 also a tab or its virtual space, null the end of the text. */
const endsLine = (code: Code) => code === null || code < -2;
const isSpace = (code: Code) => code !== null && (code < 0 || code === 32);

// What the last failed tries read, in source offsets. A `[[` that starts inside a failed target runs to the same
// character and goes on the same way, and its target is a suffix, so it has no more text than the failed one had:
// it fails too. The same holds for an alias that starts inside a failed alias.
type Failed = { from: number; to: number; aliasFrom: number; aliasTo: number };

function wikiLinkSyntax(): Extension {
  const failures = new WeakMap<TokenizeContext, Failed>();
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const context = this;
    let from = 0;
    let targetEnd = -1;
    let aliasEnd = -1;
    let text = false; // the part being read has something other than spaces
    const here = () => context.now().offset;

    const fail: State = (code) => {
      const failed = failures.get(context) ?? { from: 0, to: 0, aliasFrom: 0, aliasTo: 0 };
      if (targetEnd >= 0) Object.assign(failed, { from, to: targetEnd });
      if (aliasEnd >= 0) Object.assign(failed, { aliasFrom: targetEnd, aliasTo: aliasEnd });
      failures.set(context, failed);
      return nok(code);
    };

    const start: State = (code) => {
      from = here();
      const failed = failures.get(context);
      if (failed && from > failed.from && from < failed.to) return nok(code);
      effects.enter("wikiLink");
      effects.enter("wikiLinkMarker");
      effects.consume(code);
      return secondOpen;
    };
    const secondOpen: State = (code) => {
      if (code !== OPEN) return nok(code);
      effects.consume(code);
      return opened;
    };
    const opened: State = (code) => {
      effects.exit("wikiLinkMarker");
      if (endsLine(code)) return nok(code);
      effects.enter("wikiLinkData");
      effects.enter("wikiLinkTarget");
      return target(code);
    };
    const target: State = (code) => {
      if (code === DIVIDER || code === CLOSE || endsLine(code)) {
        targetEnd = here();
        if (!text || endsLine(code)) return fail(code);
        effects.exit("wikiLinkTarget");
        if (code === CLOSE) return close(code);
        const failed = failures.get(context);
        if (failed && targetEnd >= failed.aliasFrom && targetEnd < failed.aliasTo) return fail(code);
        effects.enter("wikiLinkAliasMarker");
        effects.consume(code);
        return divided;
      }
      if (!isSpace(code)) text = true;
      effects.consume(code);
      return target;
    };
    const divided: State = (code) => {
      effects.exit("wikiLinkAliasMarker");
      effects.enter("wikiLinkAlias");
      text = false;
      return alias(code);
    };
    const alias: State = (code) => {
      if (code === CLOSE || endsLine(code)) {
        aliasEnd = here();
        if (!text || endsLine(code)) return fail(code);
        effects.exit("wikiLinkAlias");
        return close(code);
      }
      if (!isSpace(code)) text = true;
      effects.consume(code);
      return alias;
    };
    const close: State = (code) => {
      effects.exit("wikiLinkData");
      effects.enter("wikiLinkMarker");
      effects.consume(code);
      return secondClose;
    };
    const secondClose: State = (code) => {
      if (code !== CLOSE) return fail(code);
      effects.consume(code);
      effects.exit("wikiLinkMarker");
      effects.exit("wikiLink");
      return ok;
    };
    return start;
  };
  return { text: { [OPEN!]: { tokenize } } };
}

/** `.use(remarkOndenWikiLink)` wherever `[[…]]` is read; takes no options. */
export function remarkOndenWikiLink(this: Processor): void {
  remarkWikiLink.call(this, WIKILINK_SYNTAX);
  const data = this.data() as { micromarkExtensions: Extension[] };
  data.micromarkExtensions[data.micromarkExtensions.length - 1] = wikiLinkSyntax();
}
