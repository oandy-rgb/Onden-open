// A fetched body as text, in the encoding it declares, in a browser's order:
// a byte-order mark, the Content-Type header's charset, the XML declaration,
// a page's <meta> tag; UTF-8 when nothing names one the platform knows. Two
// departures, for bodies that would otherwise come out wrong: JSON is UTF-8
// whatever it says, and so is valid UTF-8 labelled with the old windows-1252
// (ISO-8859-1) default.

import { metaTags } from "./htmlMeta.js";

/** How far into a document its own declaration is looked for. */
const PRESCAN_BYTES = 16 * 1024;
/** Names Windows servers send that the encoding standard does not list. */
const ALIASES: Record<string, string> = { ms950: "big5", cp950: "big5", "windows-950": "big5" };

function decoderFor(label: string | undefined): TextDecoder | null {
  if (!label) return null;
  const name = label.trim().toLowerCase();
  try {
    return new TextDecoder(ALIASES[name] ?? name);
  } catch {
    return null;
  }
}

function byteOrderMark(body: Uint8Array): string | undefined {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return "utf-8";
  if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
  if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
  return undefined;
}

const CHARSET_PARAM = /;\s*charset\s*=\s*["']?([^"';\s]+)/i;
// Real feeds put blank lines before it.
const XML_DECLARATION = /^\s*<\?xml\s[^<>]*?\bencoding\s*=\s*["']([^"']+)["']/;

/** A name the document wrote in bytes read as ASCII: those bytes cannot be
 *  UTF-16, so a `utf-16` there means the body is UTF-8 (as a browser reads it). */
function encodingNamedInAscii(named: string): string {
  return /^utf-16/i.test(named) ? "utf-8" : named;
}

/** The encoding the document names in its own bytes (all of them ASCII, so read as latin1). */
function inDocument(body: Buffer, contentType: string): string | undefined {
  const head = body.toString("latin1", 0, PRESCAN_BYTES);
  const xml = XML_DECLARATION.exec(head)?.[1];
  // Only a page has <meta>: a JSON or text body that merely quotes one is not declaring anything.
  if (xml || (contentType && !/html/i.test(contentType))) return xml && encodingNamedInAscii(xml);
  // A commented-out tag declares nothing.
  for (const tag of metaTags(head.replace(/<!--[\s\S]*?(?:-->|$)/g, ""))) {
    const named = tag.get("charset")
      ?? (tag.get("http-equiv")?.toLowerCase() === "content-type" ? CHARSET_PARAM.exec(tag.get("content") ?? "")?.[1] : undefined);
    if (named) return encodingNamedInAscii(named);
  }
  return undefined;
}

function isUtf8(body: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
}

export function declaredText(body: Buffer, contentType = ""): string {
  const marked = decoderFor(byteOrderMark(body));
  if (marked) return marked.decode(body);
  if (/json/i.test(contentType)) return new TextDecoder().decode(body);
  const declared = decoderFor(CHARSET_PARAM.exec(contentType)?.[1]) ?? decoderFor(inDocument(body, contentType));
  if (!declared || (declared.encoding === "windows-1252" && isUtf8(body))) return new TextDecoder().decode(body);
  return declared.decode(body);
}
