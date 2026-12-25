// A unit too large for one page of the inbox travels in PIECES: the sender cuts its JSON text into several pages, the receiver joins them before anything looks at the
// bundle. This file is the only place that knows the form; everything before the cut and after the join sees ordinary pages.
//
//   const wire = cutIntoPieces(pages);        // sender, only to a peer that says it joins pieces (services/peerExchange.ts)
//   const pages = joinPieces(wire);           // receiver, pages in page order (spine/stampedBundle.ts bundleOf)
//
// A PIECE PAGE is the header, `pages`, `page` and `piece: { of, n, count, text }`: piece `n` of `count` of the JSON text of one item of `of` (`items` or `history`);
// the pieces of one unit are consecutive pages. It has NO `items` and NO `history`, so a node that does not know pieces refuses it (`bundle_malformed`, or the
// route's shape check) and never takes it as an empty page, which would move what it holds past a unit it never got.
//
// Nothing here raises a limit: each page, a piece page too, is held to PAGE_LIMIT_BYTES and counted against the inbox's total (spine/stampedInbox.ts), so a joined
// unit is never larger than what was already let in.
import { bundleRefused } from "./bundleRefusal.js";
import type { BundleItem, ChangeBundlePage } from "./snapshotSql.js";
import type { HistoryItem } from "./historyLayer.js";

/** The most bytes of content one page of a bundle may hold in a receiver's inbox. */
export const PAGE_LIMIT_BYTES = 8 * 1024 * 1024;
/** The most bytes a piece takes in its page, as a JSON string: half the limit, the size a sender's pages aim at. */
const PIECE_BYTES = PAGE_LIMIT_BYTES / 2;

type Piece = { of: "items" | "history"; n: number; count: number; text: string };
type PiecePage = Omit<ChangeBundlePage, "items" | "history"> & { piece: Piece };
/** A page as it travels and as the inbox keeps it. */
export type WirePage = ChangeBundlePage | PiecePage;
/** What a page holds besides its header and number: what the inbox stores of it. */
export type PageContent = Pick<ChangeBundlePage, "items" | "history"> | Pick<PiecePage, "piece">;

const bytesOf = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
const malformed = (why: string) => bundleRefused("bundle_malformed", why, 422);

/** The header of a page: what every page of one bundle says alike. */
export function headerOf(page: WirePage) {
  const { page: _page, items: _items, history: _history, piece: _piece, ...header } = page as ChangeBundlePage & PiecePage;
  return header;
}

/** The content of a page, its form checked (a page arrives from another node). */
export function contentOf(page: WirePage): PageContent {
  const { items, history, piece } = page as Partial<ChangeBundlePage & PiecePage>;
  if (piece === undefined) {
    if (!Array.isArray(items) || !Array.isArray(history)) throw malformed("a page carries its items and its versions, each a list");
    return { items, history };
  }
  const whole = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 1;
  if (items !== undefined || history !== undefined || piece === null || typeof piece !== "object" || (piece.of !== "items" && piece.of !== "history")
    || !whole(piece.n) || !whole(piece.count) || piece.n > piece.count || typeof piece.text !== "string") {
    throw malformed("a page that is a piece of a unit says which piece of how many, and carries nothing else");
  }
  return { piece: { of: piece.of, n: piece.n, count: piece.count, text: piece.text } };
}

/** `text` in parts that each take at most PIECE_BYTES as a JSON string (escapes counted), never between the two halves of a surrogate pair (a database refuses a
 *  lone half). */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + PIECE_BYTES);
    for (let size; ;) {
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      size = bytesOf(text.slice(at, end));
      if (size <= PIECE_BYTES) break;
      end = at + Math.floor((end - at) * (PIECE_BYTES / size) * 0.95);
    }
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

/** The pages of a bundle as they travel: a page past the limit, which holds one unit alone (spine/stampedBundle.ts readBundlePages), becomes that unit's pieces; the
 *  others are as they are; all are numbered again. */
export function cutIntoPieces(pages: readonly ChangeBundlePage[]): WirePage[] {
  const out: WirePage[] = [];
  for (const page of pages) {
    const units = page.items.length + page.history.length;
    if (units !== 1 || bytesOf({ items: page.items, history: page.history }) <= PAGE_LIMIT_BYTES) { out.push(page); continue; }
    const of = page.items.length ? "items" as const : "history" as const;
    const parts = partsOf(JSON.stringify(page[of][0]));
    const header = headerOf(page);
    parts.forEach((text, i) => out.push({ ...header, page: 0, piece: { of, n: i + 1, count: parts.length, text } }));
  }
  return out.map((p, i) => ({ ...p, page: i + 1, pages: out.length }));
}

/** Pages in page order with every cut unit whole again, on the page its last piece came on (so page numbers stay unique and in order). Refused when the pieces do
 *  not follow one another to the last (`bundle_malformed`). */
export function joinPieces(pages: readonly WirePage[]): ChangeBundlePage[] {
  const out: ChangeBundlePage[] = [];
  let open: { of: Piece["of"]; count: number; texts: string[] } | null = null;
  for (const page of pages) {
    const content = contentOf(page);
    if (!("piece" in content)) {
      if (open) throw malformed("the pieces of a unit stop before its last");
      out.push(page as ChangeBundlePage);
      continue;
    }
    const { of, n, count, text } = content.piece;
    open ??= { of, count, texts: [] };
    if (of !== open.of || count !== open.count || n !== open.texts.length + 1) throw malformed("the pieces of a unit do not follow one another");
    open.texts.push(text);
    if (n < count) continue;
    let unit: unknown;
    try { unit = JSON.parse(open.texts.join("")); } catch { throw malformed("the pieces of a unit do not make one"); }
    if (unit === null || typeof unit !== "object") throw malformed("the pieces of a unit do not make one");
    out.push({ ...headerOf(page), page: page.page, items: of === "items" ? [unit as BundleItem] : [], history: of === "history" ? [unit as HistoryItem] : [] });
    open = null;
  }
  if (open) throw malformed("the pieces of a unit stop before its last");
  return out;
}
