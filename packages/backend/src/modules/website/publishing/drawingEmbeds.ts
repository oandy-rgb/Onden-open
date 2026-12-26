// `![[drawing]]` embeds on the published site (grammar: @onden/markdown
// embeds.ts). The site shows an embedded drawing as a picture, and an embed
// of a note that isn't on the site as an inert placeholder — the same rule
// as an unpublished [[link]] (redaction.ts).
//
// The picture travels with the note that embeds it (owner 2026-11-20, after
// Quartz: the pictures a published note embeds are published with it, the
// privacy line is the excluded folder): a drawing in a space that does not
// publish still shows where a published note embeds it. Only the picture of
// exactly what is embedded leaves — the whole drawing for `![[drawing]]`, the
// quoted area for `![[drawing|ink=頁@x,y,w,h]]` — never its title, slug, id on
// the site, other pages or strokes outside the area; the drawing gets no page
// and no link. Who may lend a picture is publishedSet.pictureSourceIds (not
// 「不發布」, live, a space the site's owner owns) and, at publish, the
// publisher's read access. A PDF's pages are not drawn: the server has no PDF
// renderer, so an embed of a PDF note keeps the placeholder.
//
// Two steps, so that a takedown still applies at once (model B,
// docs/architecture/site-render-model.md):
//   - publish (carryEmbeddedPictures, from buildCandidate, BEFORE redaction,
//     which would make an embed of an unpublished drawing inert): each embed
//     of a drawing becomes `![label](onden-picture:<key>)` in the note's text
//     and its picture an entry of the note's `pictures` (`{ key,
//     source_node_id, svg }`), frozen as drawn now. The embed's own text (the
//     drawing's name) does not stay in the snapshot;
//   - serve (serveDrawingEmbeds, from applyTakedown after the takedown filter
//     and from the publish preview): a picture whose drawing may still lend it
//     (takenDown.servedPictureSources) becomes an inert data: image, any other
//     the author's label or the site's placeholder word; `pictures` is then
//     dropped, so no drawing id is served. An embed of a note still on the
//     site becomes a link to it, anything else the placeholder. The bodies of
//     the embeds that became links stay on the node as `embeds`, so a page can
//     tell "embeds a passage of this note" from "links to this note" (the
//     "Linked from" list); they are the node's own text, naming only pages
//     that are still on the site.
// The served markdown is plain Markdown (`![name](data:image/svg+xml…)`), so
// the site, the share link, the zip export and the static host all render it
// without knowing about embeds. Pages resolve as the site resolves links
// (@onden/markdown servedLinkTarget), so `![[name.excalidraw]]` names the
// imported drawing titled `name`.
//
// Snapshots stored before 2026-11-20 froze a published drawing's picture on
// the drawing's own node (`drawing_svg`, `drawing_regions`) and kept the
// embed; serveDrawingEmbeds still reads those until the next publish replaces
// the snapshot.

import { embedLabel, embedMatches, formatInkRegion, nodeRefId, servedLinkTarget, type EmbedMatch, type ServedPage } from "@onden/markdown";
import { inkPages, noteHandwriting, pendingPictureHref, placedStickerMarkup, placedStickersUnder, siteRegionPicture, wholeInkToSvg } from "@onden/markdown/ink";
import { composeStickerPictures } from "../../../services/stickerPictures.js";
import { PDF_LINES_ATTR } from "@onden/markdown/contract";
import { decodePdfLines, pdfAreaText } from "@onden/markdown/note-pages";
import { REGION_QUOTE_LABEL } from "../../../services/regionQuotes.js";
import { db } from "../../../dbKysely.js";
import type { ActorCtx } from "../../../types.js";
import { handwritingSourcesOf, pageStickerRows } from "../../../services/noteHandwriting.js";
import { embedSearch, pictureSourceIds, publishedNodeIds, readablePictureSources } from "./publishedSet.js";

/** One embedded picture a note carries (publish step), named in its text by `key`. */
type CarriedPicture = {
  key: string; source_node_id: string; svg: string;
  /** A whole drawing with more pages than its first: how many more (they are not drawn — the app's embed shows the
   *  first page too). Told in the publish preview; not served. */
  pages_not_shown?: number;
};

/** The text inside a quoted area of a PDF page a note embeds (publish step), named in its text by `key`; `source_node_id` is the
 *  PDF note it is read from. Carried like a picture, so the same rules decide at every serve whether it is shown. */
type CarriedQuote = { key: string; source_node_id: string; text: string };

type EmbedNode = {
  id?: unknown; title?: unknown; slug?: unknown; markdown?: unknown;
  pictures?: CarriedPicture[];
  quotes?: CarriedQuote[];
  /** A snapshot from before 2026-11-20: a published drawing's picture on its own node. */
  drawing_svg?: string;
  /** The same, the quoted areas of it, by region text (formatInkRegion). */
  drawing_regions?: Record<string, string>;
  embeds?: string[];
};

const pageOf = (n: EmbedNode, aliases?: readonly string[]): ServedPage => ({
  id: String(n.id), title: String(n.title ?? ""), slug: String(n.slug ?? ""), ...(aliases ? { aliases } : {}),
});

/** An inert picture a Markdown image can carry inline (the renderers let
 *  data:image through on src, and an <img> never runs an SVG's script). */
const svgDataUri = (svg: string): string => `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;

function rewriteEmbeds(markdown: string, replace: (m: EmbedMatch) => string | null): string {
  let out = "", last = 0;
  for (const m of embedMatches(markdown)) {
    const next = replace(m);
    if (next === null) continue;
    out += markdown.slice(last, m.start) + next;
    last = m.end;
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

/** Where a carried picture stands in a note's frozen text, until serveDrawingEmbeds draws it or puts the placeholder
 *  there. A scheme no renderer loads: should a copy ever skip the serve step, the sanitizer drops the address and
 *  nothing shows. */
const PICTURE_SCHEME = "onden-picture:";
const MARK_OPEN = `](${PICTURE_SCHEME}`;
const PICTURE_KEY = /^p\d{1,6}$/;

/** An embed's label as Markdown alt text: without brackets or backslashes, so it can neither end the alt early nor
 *  hide the mark's start (replacePictureMarks). */
const altOf = (label: string) => label.replace(/[[\]\\\n]/g, "");

/** `markdown` with every mark carryEmbeddedPictures wrote (`![alt](onden-picture:<key>)`) replaced by
 *  `replace(alt, key)`. Reads only those marks — no other image — and runs once over the text. */
function replacePictureMarks(markdown: string, replace: (alt: string, key: string) => string): string {
  let out = "", last = 0, at = markdown.indexOf(MARK_OPEN);
  while (at !== -1) {
    const start = markdown.lastIndexOf("![", at);
    const close = markdown.indexOf(")", at);
    const key = close === -1 ? "" : markdown.slice(at + MARK_OPEN.length, close);
    const alt = start === -1 ? "" : markdown.slice(start + 2, at);
    if (start >= last && PICTURE_KEY.test(key) && altOf(alt) === alt) {
      out += markdown.slice(last, start) + replace(alt, key);
      last = close + 1;
    }
    at = markdown.indexOf(MARK_OPEN, Math.max(last, at + 1));
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

/** A drawing an embed may name: a published page or a drawing the publisher may read. */
type DrawingRow = ServedPage & { published: boolean };

/** Whether a publish now would take `nodeId` along: it is a page of the site, or a page of the site embeds it (whole or a
 *  quoted area) and it may lend its picture. What of it shows is noteHandwriting's answer, not this. A title two notes
 *  share counts for both: the caller asks before making pages public, so a doubt says yes. */
export async function siteCarries(workspaceId: string, nodeId: string): Promise<boolean> {
  const published = await publishedNodeIds(workspaceId);
  if (published.has(nodeId)) return true;
  if (published.size === 0 || !(await pictureSourceIds(workspaceId, [nodeId])).has(nodeId)) return false;
  const { note, hosts } = await embedSearch(workspaceId, nodeId, published);
  if (!note) return false;
  const target: ServedPage = { id: nodeId, ...note };
  return hosts.some((host) => embedMatches(String(host.markdown)).some((m) => {
    if (!m.target || m.blockId || m.heading) return false;
    const id = nodeRefId(m.target);
    return id ? id === nodeId.toLowerCase() : !!servedLinkTarget(m.target, [target], String(host.id));
  }));
}

/** Publish step, over the published set BEFORE redaction: each embed of a drawing in a published note becomes a
 *  picture the note carries (`pictures`), named in its text by a mark that holds the author's label only. An embed
 *  resolves as the site resolves links (servedLinkTarget, aliases included): a published page first, else a drawing
 *  `actor` may read and that may lend its picture; one by id (`onden://node/<id>`, a quoted area) names that note.
 *  An embed of a note that is not a drawing, of a PDF, or of an area with nothing in it is left as written: the
 *  ordinary rules (redaction, serveDrawingEmbeds) handle it. `aliases` (publishedAliases) are read here only.
 *  Mutates `nodes`. */
export async function carryEmbeddedPictures(
  workspaceId: string,
  nodes: EmbedNode[],
  actor: ActorCtx | null,
  aliases: ReadonlyMap<string, string[]> | undefined,
): Promise<void> {
  const hosts = nodes.filter((n) => typeof n.markdown === "string" && n.markdown.includes("![["));
  if (hosts.length === 0) return;
  const published: DrawingRow[] = nodes.map((n) => ({ ...pageOf(n, aliases?.get(String(n.id))), published: true }));
  const publishedIds = new Set(published.map((p) => p.id));
  const privates: DrawingRow[] = (await readablePictureSources(workspaceId, actor, publishedIds)).map((p) => ({ ...p, published: false }));
  const byId = new Map([...published, ...privates].map((p) => [p.id.toLowerCase(), p]));
  const resolve = (m: EmbedMatch, fromId: string): DrawingRow | null => {
    if (!m.target || m.blockId || m.heading) return null; // `![[#^id]]`, a passage: not a picture
    const id = nodeRefId(m.target);
    if (id) return byId.get(id) ?? null;
    return servedLinkTarget(m.target, published, fromId) ?? servedLinkTarget(m.target, privates, fromId);
  };
  const named = new Map<EmbedNode, Array<{ m: EmbedMatch; drawing: DrawingRow }>>();
  const wanted = new Set<string>();
  for (const n of hosts) {
    for (const m of embedMatches(n.markdown as string)) {
      const drawing = resolve(m, String(n.id));
      if (!drawing) continue;
      named.set(n, [...(named.get(n) ?? []), { m, drawing }]);
      wanted.add(drawing.id);
    }
  }
  if (wanted.size === 0) return;
  // A whole-drawing embed and a quoted area alike draw only what may be public (@onden/markdown noteHandwriting).
  const inkOf = await handwritingSourcesOf(workspaceId, [...wanted]);
  // A quoted area of a published PDF page: its text, looked up over the text as written (positions of the original), whether or not
  // the PDF also carries handwriting (a PDF someone wrote on is drawn as its strokes and keeps its words too).
  const quotesAt = await quotePdfAreas(workspaceId, named);
  // The text boxes laid on a quoted page come along (the pictures do not: an SVG shown as an image loads no other file).
  const quoted = [...named.values()].some((hits) => hits.some(({ m, drawing }) => m.inkRegion && inkOf.has(drawing.id)));
  const textOf = new Map(quoted
    ? (await db.selectFrom("node_attributes").select(["node_id", "value"])
      .where("workspace_id", "=", workspaceId).where("node_id", "in", [...inkOf.keys()]).where("key", "=", "page_text").execute())
      .map((r) => [String(r.node_id), r.value] as const)
    : []);
  // Stickers placed on those drawings come along; a picture inside one is named only (fillStickerPictures).
  const stuckOf = await pageStickerRows(workspaceId, [...inkOf.keys()]);
  const whole = new Map<string, string | null>();
  for (const [n, hits] of named) {
    const pictures: CarriedPicture[] = [];
    const keyOf = new Map<string, string>(); // one entry per distinct picture of this note
    const at = new Map<number, string>();
    for (const { m, drawing } of hits) {
      const source = inkOf.get(drawing.id);
      const raw = source ? noteHandwriting(source) : null;
      if (raw === null) continue; // not a drawing (a note, a PDF no one wrote on): the ordinary rules
      const region = m.inkRegion && formatInkRegion(m.inkRegion);
      if (m.inkRegion && !region) continue;
      let svg: string | null;
      if (m.inkRegion) {
        const picture = siteRegionPicture(raw, m.inkRegion, textOf.get(drawing.id), { images: stuckOf.get(drawing.id), sticker: (s) => placedStickerMarkup(s, pendingPictureHref) });
        svg = picture.kind === "picture" ? picture.svg : null;
      } else {
        if (!whole.has(drawing.id)) whole.set(drawing.id, wholeInkToSvg(raw, placedStickersUnder(stuckOf.get(drawing.id), pendingPictureHref)));
        svg = whole.get(drawing.id) ?? null;
      }
      if (!svg) continue; // nothing drawn there: left as written
      const id = `${drawing.id}|${region ?? ""}`;
      let key = keyOf.get(id);
      if (!key) {
        key = `p${pictures.length + 1}`;
        keyOf.set(id, key);
        const more = m.inkRegion ? 0 : Math.max(0, inkPages(raw).length - 1); // a whole drawing shows its first page
        pictures.push({ key, source_node_id: drawing.id, svg, ...(more > 0 ? { pages_not_shown: more } : {}) });
      }
      at.set(m.start, key);
    }
    const quoteAt = quotesAt.get(n);
    if (pictures.length === 0 && !quoteAt) continue;
    // One pass over the text as written, so every mark lands on the embed it was found at. Not a quote's text itself: a mark after
    // the embed (or its picture) and the text carried beside it, with the note it is read from, so a PDF page taken off the site
    // (「不發布」, trashed, moved to a personal or unpublished space) takes its words off with it at the next serve, and a permanent
    // delete drops them (purgedContent.withoutNodes drops every entry naming a gone note).
    const source = n.markdown as string;
    const quotes: CarriedQuote[] = [];
    n.markdown = rewriteEmbeds(source, (m) => {
      const key = at.get(m.start);
      const quote = quoteAt?.get(m.start);
      if (!key && !quote) return null;
      const shown = key ? `![${altOf(m.label ?? "")}](${PICTURE_SCHEME}${key})` : source.slice(m.start, m.end);
      if (!quote) return shown;
      const quoteKey = `q${quotes.length + 1}`;
      quotes.push({ key: quoteKey, ...quote });
      return `${shown}\n\n${QUOTE_MARK_OPEN}${quoteKey})\n`;
    });
    if (pictures.length > 0) n.pictures = pictures;
    if (quotes.length > 0) n.quotes = quotes;
  }
}

/** carryEmbeddedPictures' step for quoted areas of published PDF pages: for each host, the embeds (by their position in the text as
 *  written) of an area of a published note whose page keeps its lines, with the text inside the area and the note it is read from.
 *  Reads only; carryEmbeddedPictures writes the marks with the pictures'. serveDrawingEmbeds shows a quote only while that PDF is
 *  still a page of the site. */
async function quotePdfAreas(
  workspaceId: string, named: ReadonlyMap<EmbedNode, Array<{ m: EmbedMatch; drawing: DrawingRow }>>,
): Promise<Map<EmbedNode, Map<number, { source_node_id: string; text: string }>>> {
  const out = new Map<EmbedNode, Map<number, { source_node_id: string; text: string }>>();
  const ids = [...new Set([...named.values()].flatMap((hits) => hits.filter(({ m, drawing }) => m.inkRegion && drawing.published).map(({ drawing }) => drawing.id)))];
  if (ids.length === 0) return out;
  const linesOf = new Map((await db.selectFrom("node_attributes").select(["node_id", "value"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", ids).where("key", "=", PDF_LINES_ATTR).execute())
    .map((r) => [String(r.node_id), decodePdfLines(r.value)] as const));
  for (const [n, hits] of named) {
    const textAt = new Map<number, { source_node_id: string; text: string }>();
    for (const { m, drawing } of hits) {
      const pages = m.inkRegion && drawing.published ? linesOf.get(drawing.id) : undefined;
      const text = pages ? pdfAreaText(pages[m.inkRegion!.page], m.inkRegion!) : "";
      if (text) textAt.set(m.start, { source_node_id: drawing.id, text });
    }
    if (textAt.size > 0) out.set(n, textAt);
  }
  return out;
}

/** Where a carried quote stands in a note's frozen text until serveDrawingEmbeds writes it or drops it: an empty link of a scheme no
 *  renderer loads, so a copy that skipped the serve step shows nothing. */
const QUOTE_MARK_OPEN = "[](onden-quote:";
const QUOTE_MARK = /\[\]\(onden-quote:(q\d{1,6})\)/g;

/** What the serve step writes in place of what is not on the site: `privateText` for an embed with no label of its
 *  own (the site's language, siteWords), `drawingAlt` as the alt of a picture whose embed had no label. */
type EmbedWords = { privateText: string; drawingAlt: string };

/** Serve step, over the nodes still on the site (after redaction): each carried picture whose drawing `showsPicture`
 *  becomes an inert data: image, any other its label or `words.privateText`; an embed of a note among `nodes`
 *  becomes a link to it, of anything else the placeholder. `pictures` (and an old snapshot's `drawing_svg`,
 *  `drawing_regions`) is removed from every node. Resolves as the site does, without aliases. Mutates `nodes`. */
export function serveDrawingEmbeds(nodes: EmbedNode[], showsPicture: (drawingId: string) => boolean, words: EmbedWords): void {
  const pages = nodes.map((n) => pageOf(n));
  const servedIds = new Set(pages.map((p) => p.id));
  const svgOf = new Map(nodes.map((n) => [String(n.id), n.drawing_svg]));
  const regionsOf = new Map(nodes.map((n) => [String(n.id), n.drawing_regions]));
  const image = (alt: string, svg: string) => `![${alt || altOf(words.drawingAlt)}](${svgDataUri(svg)})`;
  for (const n of nodes) {
    delete n.embeds;
    if (typeof n.markdown !== "string") continue;
    let markdown = n.markdown;
    if (markdown.includes(PICTURE_SCHEME)) {
      const carried = new Map((n.pictures ?? []).map((p) => [p.key, p]));
      markdown = replacePictureMarks(markdown, (alt, key) => {
        const picture = carried.get(key);
        return picture && showsPicture(picture.source_node_id) ? image(alt, picture.svg) : alt || words.privateText;
      });
      n.markdown = markdown;
    }
    if (markdown.includes(QUOTE_MARK_OPEN)) {
      // A quoted area's text, only while its PDF page is still on the served site (not unpublished, trashed, or moved to a
      // personal/unpublished space); otherwise nothing.
      const carried = new Map((n.quotes ?? []).map((q) => [q.key, q]));
      markdown = markdown.replace(QUOTE_MARK, (_mark, key: string) => {
        const quote = carried.get(key);
        return quote && servedIds.has(quote.source_node_id) ? `> ${REGION_QUOTE_LABEL}${quote.text.replace(/\n/g, " / ")}` : "";
      });
      n.markdown = markdown;
    }
    if (!markdown.includes("![[")) continue;
    const linked: string[] = [];
    n.markdown = rewriteEmbeds(markdown, (m) => {
      if (!m.target) return null;
      const page = servedLinkTarget(m.target, pages, String(n.id));
      if (!page) return m.label ?? words.privateText;
      if (m.inkRegion) {
        // An old snapshot's quoted region: its frozen picture, or (page gone, nothing in it) nothing — never the whole drawing.
        const picture = regionsOf.get(page.id)?.[formatInkRegion(m.inkRegion) ?? ""];
        return picture ? image(altOf(embedLabel(m)), picture) : m.label ?? "";
      }
      const svg = svgOf.get(page.id);
      if (svg) return image(altOf(embedLabel(m)), svg);
      linked.push(m.body);
      return `[[${m.body}]]`; // a note on the site: a link to it, until the site shows notes in place
    });
    if (linked.length > 0) n.embeds = [...new Set(linked)];
  }
  for (const n of nodes) { delete n.pictures; delete n.quotes; delete n.drawing_svg; delete n.drawing_regions; }
}

/** Before serveDrawingEmbeds: the pictures inside the stickers of the carried drawings, as a reader may see them now
 *  (`mayShow`: the rule of the picture's own address). Mutates `nodes`. */
export async function fillStickerPictures(nodes: ReadonlyArray<EmbedNode>, mayShow: (filename: string) => Promise<boolean>): Promise<void> {
  for (const n of nodes) {
    for (const picture of Array.isArray(n.pictures) ? n.pictures : []) picture.svg = await composeStickerPictures(picture.svg, mayShow);
  }
}

/** The drawings whose pictures `nodes` carry, once each. */
export function pictureSourcesOf(nodes: ReadonlyArray<EmbedNode>): string[] {
  return [...new Set(nodes.flatMap((n) => (Array.isArray(n.pictures) ? n.pictures.map((p) => p.source_node_id) : [])))];
}

type PreviewPicture = { source_id: string; node_ids: string[]; picture: string; source_on_site: boolean; pages_not_shown?: number };

/** Each distinct picture `nodes` carry — one per drawing and image, so two drawings that look the same (a drawing
 *  and its copy) are two rows, each with its own 「不公開」 — with the notes that show it: what the publish preview
 *  lists under 「會一起公開的圖」. `picture` is the data: address the site shows. */
export function carriedPictures(nodes: ReadonlyArray<EmbedNode>): PreviewPicture[] {
  const out = new Map<string, PreviewPicture>();
  // A drawing that is itself among `nodes` has a page of its own: keeping it off takes that page down too.
  const pages = new Set(nodes.map((n) => String(n.id)));
  for (const n of nodes) {
    for (const p of Array.isArray(n.pictures) ? n.pictures : []) {
      const id = `${p.source_node_id}|${p.svg}`;
      const entry = out.get(id) ?? {
        source_id: p.source_node_id, node_ids: [], picture: svgDataUri(p.svg), source_on_site: pages.has(p.source_node_id),
        ...(p.pages_not_shown ? { pages_not_shown: p.pages_not_shown } : {}),
      };
      if (!entry.node_ids.includes(String(n.id))) entry.node_ids.push(String(n.id));
      out.set(id, entry);
    }
  }
  return [...out.values()];
}

/** The payload's list of the drawings whose pictures it carries (`picture_sources`, written by buildCandidate): a
 *  small array the takedown bookkeeping and the website module's hooks read instead of scanning every note's
 *  pictures. Each entry names its drawing as `source_node_id`, so a permanent delete drops it
 *  (purgedContent.withoutNodes). Null when there is none. */
export function pictureSourceList(nodes: ReadonlyArray<EmbedNode>): Array<{ source_node_id: string }> | null {
  const ids = pictureSourcesOf(nodes).sort();
  return ids.length > 0 ? ids.map((id) => ({ source_node_id: id })) : null;
}
