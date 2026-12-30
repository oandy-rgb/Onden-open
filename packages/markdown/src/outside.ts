// The leaf of what a page loads from outside Onden (entry "@onden/markdown/outside"): which address is outside, the
// one answer for the AI-answer preview (frontend components/OutsideContent) and for an AI's direct write
// (outsideContent.ts); and which pictures and videos the app draws on its own (a cover, a property a gallery shows).

import { firstImage } from "./firstImage.js";
import { parseFrontmatter } from "./frontmatter.js";
import { isImageName, mediaTypeOf } from "./mediaTypes.js";
import { MEDIA_URL_PREFIX, mediaSrc } from "./mediaRefs.js";
import { isHttpUrl, isSafeImageSrc, SAFE_DATA_IMAGE_SRC } from "./urlSchemes.js";

export { framedAddressOf, linkedVideoOf } from "./mediaEmbed.js";

/** Stand for this Onden where there is no page to ask (the server). Two, sharing neither scheme nor name: only an
 *  address that names no host of its own is on both, so none can be written that passes for Onden's. */
const NO_PAGE = ["http://onden.invalid", "https://elsewhere.invalid"];

/** `address` as loaded from the page at `origin`. Only two things name no one: a `data:`/`blob:` address, and a file
 *  uploaded to Onden. An address that cannot be read is outside. */
export function isOutsideAddress(address: string, origin?: string): boolean {
  return (origin ? [origin] : NO_PAGE).some((page) => isOutsidePage(address, page));
}

function isOutsidePage(address: string, page: string): boolean {
  try {
    const url = new URL(address, page);
    if (url.protocol === "data:" || url.protocol === "blob:") return false;
    return !(url.origin === new URL(page).origin && url.pathname.startsWith(MEDIA_URL_PREFIX));
  } catch {
    return true;
  }
}

// Field names that, by convention, hold a cover/preview image.
const COVER_FIELD_HINTS = ["cover", "image", "thumbnail", "thumb", "photo", "banner"];

/** A field whose name says it holds a picture. */
export function isCoverField(name: string): boolean {
  const lower = name.toLowerCase();
  return COVER_FIELD_HINTS.some((hint) => lower.includes(hint));
}

/** A value that reads as a picture: an absolute http(s) or site-relative address ending in an image extension, or a
 *  data: image URL. */
export function looksLikeImage(value: string): boolean {
  return (isSafeImageSrc(value) && isImageName(value)) || SAFE_DATA_IMAGE_SRC.test(value);
}

/** The picture a note chose as its cover, or none. The cover is opt-in, by the note's own property (its frontmatter):
 *  `cover: true` takes its first picture, `cover: <image address>` that picture. A first picture is not a cover by default:
 *  a slide or a diagram cut to a banner above the title is worse than no cover. */
export function coverOf(markdown: string): string | undefined {
  const value = (parseFrontmatter(markdown).cover ?? "").trim();
  if (!value || /^(false|no|0)$/i.test(value)) return undefined;
  if (/^(true|yes|1)$/i.test(value)) return firstImage(markdown, (url) => !!mediaSrc(url));
  return mediaSrc(value) ? value : undefined;
}

// A whiteboard card whose whole body is one thing draws it by its own rule, not the markdown reading: a picture or
// player (a filled card), or a web address (a link card, framed straight away for a trusted video host). The card
// (frontend CardNode) and the answer to what a note loads (outsideContent.ts) both ask here.

type MediaOnlyCard = { kind: "image" | "audio" | "video"; url: string; alt: string };

/** If `body` is exactly one `![alt](url "title")` with nothing else, what it
 *  shows: an audio/video file (by its extension on the one media table,
 *  mediaTypes.ts — the sidebar's audio/video notes are written this way) is a
 *  player, any other image-capable URL an image. A known non-image file (.pdf,
 *  .docx…) is not a media card: null, as for any other body. An extensionless
 *  URL (an image CDN) stays an image. The url is the token before any optional
 *  markdown title. */
export function mediaOnlyCard(body: string): MediaOnlyCard | null {
  const m = body.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
  if (!m) return null;
  const url = m[2].trim().split(/\s+/)[0];
  if (!url) return null;
  const known = mediaTypeOf(url)?.kind;
  if (known === "audio" || known === "video") return { kind: known, url, alt: m[1] };
  if (known && known !== "image") return null;
  return { kind: "image", url, alt: m[1] };
}

/** The web address a card's body is, when it is nothing else. */
export function bareAddressCard(body: string): string | null {
  const text = body.trim();
  return isHttpUrl(text) && !/\s/.test(text) ? text : null;
}
