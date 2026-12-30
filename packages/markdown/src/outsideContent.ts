// What a note makes the browser fetch from outside Onden just by being opened: pictures, players, embedded videos, the
// front matter's cover, a property a gallery shows as a cover. A link the reader has to press is not content.
//
// The places that draw a note do not agree on how to read it, and whoever writes the text may look for the difference.
// So nothing here says what a hard piece of text means. A few forms can only be read one way (PLAIN: links, pictures
// and addresses in ordinary characters); a paragraph of only those is answered for one by one. If anything is left
// beside them that could load something, they no longer count as plain, since they may stand inside it: the paragraph as
// it is written is then asked for an address, and is itself the answer, so any change to it is something new. A case
// nobody thought of therefore counts too much, never too little.
//
// Cutting a note only takes words away from its ends, so it cannot give a screen an address the text does not hold. It
// can end inside a form, though, and leave a link's address bare, which a video site's is drawn as its player: the home
// page's first sentence ends at a full stop, also one in a link's title. So a link to a video with a title is not plain.
// Publishing also takes words out of the middle, and the home page's first paragraph its footnote marks, which can put
// a new one together: those texts are read too, each as a whole and before anything here is taken out of it
// (drawnTexts). Beside these, three readings that reach past a blank line are asked as they are: a whiteboard
// card's (outside.ts), the website's choice of a picture (firstImage.ts) and the front matter's cover.
//
// For comparing two texts, seen as they are written: a picture taken out of a code block is not told apart from the
// one inside it. Not in the package's root entry: only the server asks.

import { firstImage } from "./firstImage.js";
import { isVideoSiteAddress } from "./mediaEmbed.js";
import { mediaSrc } from "./mediaRefs.js";
import { withoutFootnoteMarks } from "./noteCuts.js";
import { bareAddressCard, coverOf, framedAddressOf, isCoverField, isOutsideAddress, looksLikeImage, mediaOnlyCard } from "./outside.js";
import { readerMarkdown, withInertLinks } from "./readerMarkdown.js";
import { isSafeImageSrc } from "./urlSchemes.js";

/** An address in ordinary characters: no bracket, quote, space, escape or reference, and no second address inside. */
const PLAIN_ADDRESS = String.raw`https?:\/\/(?:(?!\/\/|&#)[A-Za-z0-9._~/?=&%+,@:#-])+`;
/** Words with no sign that can end the form around them early (a formula's `$`, a table's `|`, …) or make them an address
 *  (no `/`). Their look (`*`, `_`, `~`) may stand anywhere. */
const PLAIN_WORDS = String.raw`[\p{L}\p{N}\p{Zs}*_~，。、；？！（）「」『』《》…—,.?'()-]`;
/** An address on Onden itself: a path, with no scheme and no host. */
const OWN_ADDRESS = String.raw`(?!\/\/)(?:(?!\/\/|&#)[A-Za-z0-9._~/?=&%+,@#-])+`;
const PLAIN_TITLE = String.raw`(?: "${PLAIN_WORDS}{0,200}")?`;
/** `[words](address)`: a link with words of its own, which loads nothing. Not after a mark that could make it more (a
 *  `!`, or what may be taken out between a `!` and it). */
const PLAIN_LINK = new RegExp(String.raw`(?<![^\p{L}\p{N}\p{Zs}\n，。、：；？！（）「」『』《》…—,.:(*_|~-])\[(?=[^\]]{0,500}[\p{L}\p{N}])${PLAIN_WORDS}{1,500}\]\((?:(${PLAIN_ADDRESS})|${OWN_ADDRESS})${PLAIN_TITLE}\)`, "gu");
/** `![words](address)`. */
const PLAIN_PICTURE = new RegExp(String.raw`!\[${PLAIN_WORDS}{0,500}\]\((${PLAIN_ADDRESS})${PLAIN_TITLE}\)`, "gu");
const PLAIN_PICTURE_OR_LINK = new RegExp(`${PLAIN_PICTURE.source}|${PLAIN_LINK.source}`, "gu");
/** The start of what the drawing takes for an address on its own, up to the next white space: over a link's `[` too. */
const RUN_ON_START = /https?:|www\./i;
/** The same of a file of Onden's, or one written into the note. */
const OWN_PICTURE = new RegExp(String.raw`!\[${PLAIN_WORDS}{0,500}\]\((?:\/api\/media\/[A-Za-z0-9._-]+|data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]*)${PLAIN_TITLE}\)`, "gu");
/** `<address>`. */
const PLAIN_ANGLE = new RegExp(String.raw`<(${PLAIN_ADDRESS})>`, "g");
/** A tag that only gives its words a look, with nothing in it. */
const PLAIN_TAG = /<\/?(?:b|br|code|del|details|div|em|hr|i|kbd|li|mark|ol|p|s|small|span|strong|sub|summary|sup|u|ul) ?\/?>/gi;
/** An address standing on its own, up to white space or to words in another script: Chinese runs on without a space. */
const PLAIN_BARE = new RegExp(String.raw`(?<![^\s\p{L}，。、：；！？])(${PLAIN_ADDRESS})(?=([^\s\x21-\x7e]*)(?:\s|$))`, "gu");

/** A picture, or a tag (a `<https://…>` link is not one). A comment after `!` is one the website takes out first. */
const TAG = /<\\*(?!https?:)[A-Za-z!?]/i;
const PICTURE = /!\\*(?:\[|<!--)/;
/** The colon of a reference definition. A footnote's is not one: its line starts with `[^`, its name has no space. */
const DEFINITION = /(?<!^ {0,3}\[\^[^\]\s]+)\]:/m;
/** A link that is not plain: with no words of its own, or the address for them, it is drawn as the video it opens. */
const LINK = /\]\(|\]\[|<https?:/i;

/** The references that can stand for a character of an address's start (a numbered one can for any), as HTML reads them. */
const REFERENCES = /&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?|&(Tab|NewLine|sol|bsol|colon|period|commat);/g;
const NAMED: Record<string, string> = { Tab: "\t", NewLine: "\n", sol: "/", bsol: "\\", colon: ":", period: ".", commat: "@" };
/** Any other name may stand for a letter of a host (a browser reads 𝕪 there as y): not looked up, but never passed over.
 *  The few here cannot. Two need no semicolon. */
const OTHER_REFERENCE = /&(?!(?:amp|lt|gt|quot|apos|nbsp);)[A-Za-z][A-Za-z0-9]*;|&ord[fm]/;
const unreferenced = (text: string): string => text.replace(REFERENCES, (_, hex?: string, decimal?: string, name?: string) => {
  if (name) return NAMED[name]!;
  const code = hex ? parseInt(hex, 16) : parseInt(decimal!, 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : "";
});
/** An address to a host: a web scheme, or two slashes with something right behind them. A space cannot start a host, so
 *  a comment in code is none; but it can start a name before the host, which an `@` ends. */
const ADDRESS = /https?:(?! )|\/\/+(?=[^ /])/i;
const ADDRESS_START = /https?:|\/\//i;
const isAddressIn = (way: string): boolean => ADDRESS.test(way) || ADDRESS_START.test(way.slice(0, Math.max(0, way.lastIndexOf("@"))));

/** Every way the characters of `text` could be an address: a backslash is a slash to a browser and nothing to
 *  Markdown, and an address is read without its tabs and line ends. */
function addressReadings(text: string): string[] {
  return [text, text.replaceAll("\\", "")]
    .map((way) => unreferenced(way).replace(/[\t\n\r]/g, "").replaceAll("\\", "/"));
}
const holdsAddress = (text: string): boolean => addressReadings(text).some(isAddressIn);
/** Whether a video site's address stands in `text`. Only the host is asked for, by the browser's own reading of one: it
 *  is what follows a scheme or a slash and any `name@`, up to the next slash, question mark or number sign. */
const holdsVideo = (text: string): boolean => addressReadings(text).some((way) => {
  if (!isAddressIn(way)) return false;
  return OTHER_REFERENCE.test(way) || way.split(/[/?#]|https?:/i).slice(1)
    .some((part) => isVideoSiteAddress(`https://${part.slice(part.lastIndexOf("@") + 1)}/`));
});

/** The raw HTML a blank line does not end (CommonMark's blocks 1 to 5), so a tag inside may run across one, and what
 *  closes each. */
const HELD: Array<[opener: RegExp, closer: RegExp]> = [
  [/<(?:pre|script|style|textarea)(?![A-Za-z0-9-])/gi, /<\/(?:pre|script|style|textarea)>/gi],
  [/<\?/g, /\?>/g],
  [/<!--/g, /-->/g],
  [/<!\[CDATA\[/g, /\]\]>/g],
  [/<![A-Za-z]/g, />/g],
];

/** `text` cut at its blank lines, but not inside raw HTML that holds them. Each opener counts, also one that others may
 *  hide: which of them are real is one of the things the screens do not agree on. */
function paragraphs(text: string): string[] {
  const held: Array<[from: number, to: number]> = [];
  for (const [opener, closer] of HELD) {
    let end = 0;
    for (const { index } of text.matchAll(opener)) {
      if (index + 2 > end - 1) {
        closer.lastIndex = index + 2;
        end = closer.exec(text) ? closer.lastIndex : text.length;
      }
      held.push([index, end]);
    }
  }
  held.sort((a, b) => a[0] - b[0]);
  const pieces: string[] = [];
  let from = 0;
  let next = 0;
  let until = 0;
  for (const gap of text.matchAll(/\n(?:[ \t]*\n)+/g)) {
    while (next < held.length && held[next]![0] < gap.index) until = Math.max(until, held[next++]![1]);
    if (until > gap.index) continue;
    pieces.push(text.slice(from, gap.index));
    from = gap.index + gap[0].length;
  }
  return [...pieces, text.slice(from)];
}

/** Ends the entry of an address known to be drawn, so that it differs from one that only stands there. */
const DRAWN = " drawn";
/** Stands where a plain form was: nothing on either side of it can join. */
const TAKEN = " \u00b7 ";

/** A paragraph's plain forms answered for (`entries`), and what is left of it: to see whether anything is, never to look
 *  for an address in, which may have run across a form that is gone. */
function withoutPlain(paragraph: string): { rest: string; entries: string[] } {
  const entries: string[] = [];
  /** With words run on to it, a video's address is not drawn as its player. */
  const alone = (_: string, address: string, words?: string): string => {
    if (isVideoSiteAddress(address)) entries.push(words ? address : address + DRAWN);
    return TAKEN;
  };
  /** Up to where the run-on is known, and whether an address before there runs on: a form it reaches is no form, and the
   *  address inside that one runs on in its turn. */
  let read = 0;
  let runsOn = false;
  let rest = paragraph
    .replace(PLAIN_PICTURE_OR_LINK, (whole, picture: string | undefined, link: string | undefined, at: number) => {
      const words = paragraph.slice(read, at).split(/[ \t\n]/);
      runsOn = (runsOn && words.length === 1) || RUN_ON_START.test(words.at(-1)!);
      read = at + whole.length;
      if (picture) { entries.push(picture + DRAWN); return TAKEN; }
      return link && isVideoSiteAddress(link) && (runsOn || whole.endsWith('")')) ? whole : TAKEN;
    })
    .replace(PLAIN_TAG, TAKEN);
  // In a tag the next two could be parts of an attribute, which ends elsewhere.
  if (TAG.test(rest)) return { rest, entries };
  rest = rest.replace(OWN_PICTURE, TAKEN);
  // What is left of a picture or a definition may take its address from the next line.
  if (PICTURE.test(rest) || DEFINITION.test(rest)) return { rest, entries };
  rest = rest.replace(PLAIN_ANGLE, (whole, address: string) => alone(whole, address)).replace(PLAIN_BARE, alone);
  return { rest, entries };
}

/** What a whiteboard card loads by its own rule for a note that is one thing. */
function cardLoads(markdown: string): string[] {
  const media = mediaOnlyCard(markdown.trim());
  const address = bareAddressCard(markdown);
  return [
    // The card asks for the address as written; an uploaded file's bare name is the media path.
    media ? mediaSrc(media.url) || media.url : "",
    address && framedAddressOf(address) ? address : "",
  ];
}

/** Every text a screen may start from: the note's, and what the website makes of it: hidden words out, links to notes
 *  that are not on the site as their words (here all of them). A publish does it, and each serving of the page once
 *  more; the home page then takes the footnote marks out of the paragraph it shows (noteCuts.ts). */
function drawnTexts(markdown: string): Set<string> {
  const publish = (text: string): string => withInertLinks(readerMarkdown(text), () => false, "-");
  const once = publish(markdown);
  const texts = [markdown, once, publish(once)];
  return new Set([...texts, ...texts.map(withoutFootnoteMarks)]);
}

/** What the text `markdown` loads from outside when drawn (absent: nothing): an address, or a whole paragraph that may
 *  hold one. For comparing with another text's entries. */
export function outsideContentOf(markdown: string): Set<string> {
  const found = new Set<string>();
  for (const text of drawnTexts(markdown)) addOutsideContent(found, text);
  return found;
}

function addOutsideContent(found: Set<string>, markdown: string): void {
  const cut = paragraphs(markdown.replace(/\r\n?/g, "\n")).map((paragraph) => ({ paragraph, ...withoutPlain(paragraph) }));
  // A picture by name takes its address from a definition anywhere in the note: then both are its paragraph.
  const pictured = cut.some(({ rest }) => PICTURE.test(rest));
  const defines = pictured && cut.some(({ paragraph, rest }) => DEFINITION.test(rest) && holdsAddress(paragraph));
  // The same of a link by name with no words, and a video's address.
  const definesVideo = cut.some(({ paragraph, rest }) => DEFINITION.test(rest) && holdsVideo(paragraph));
  const whole: string[] = [];
  for (const { paragraph, rest, entries } of cut) {
    for (const entry of entries) found.add(entry);
    const loads = PICTURE.test(rest) || TAG.test(rest) || (pictured && DEFINITION.test(rest));
    const linked = LINK.test(rest);
    const outside = (loads && holdsAddress(paragraph)) || (defines && PICTURE.test(rest))
      || holdsVideo(loads || linked || DEFINITION.test(rest) ? paragraph : rest) || (definesVideo && linked);
    if (outside) whole.push(paragraph.replace(/^\n+/, "").trimEnd());
  }
  for (const paragraph of whole) found.add(paragraph);
  /** One a reading of its own chose: drawn, unless a paragraph above holds it (which picture is chosen changes when
   *  another one goes). */
  const addDrawn = (address: string): void => {
    if (address && isOutsideAddress(address) && !whole.some((paragraph) => paragraph.includes(address))) found.add(address + DRAWN);
  };
  cardLoads(markdown).forEach(addDrawn);
  // The website's cards and share pictures pick by firstImage's own reading, which runs across blank lines: the home
  // page's design takes the first, a published row the first it may show.
  for (const url of [firstImage(markdown), firstImage(markdown, isSafeImageSrc)]) {
    if (url) addDrawn(mediaSrc(url) || url);
  }
  // The cover the note's front matter names: its published page and list rows load it.
  const cover = coverOf(markdown);
  if (cover) addDrawn(cover);
}

/** The outside address a property's value loads as a picture, or null: a gallery draws a property as a card's cover
 *  when its name says it is one, when it reads as a picture, or when a view chose it (`chosen`). Any other address
 *  shows as words. */
export function outsidePictureOf(key: string, value: string, chosen: ReadonlySet<string>): string | null {
  if (!(chosen.has(key) || isCoverField(key) || looksLikeImage(value))) return null;
  const address = mediaSrc(value);
  return address && isOutsideAddress(address) ? address : null;
}
