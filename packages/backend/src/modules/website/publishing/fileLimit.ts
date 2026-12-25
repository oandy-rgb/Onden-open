// The biggest file the static host (pagesPush) carries. The push uploads through
// GitHub's blob API, which refuses a file of about 42 MB ("input too large")
// although `git push` takes 100 MB, and one refused blob fails the whole push,
// takedowns included. So any media file over the limit (video, PDF,
// recording…) is never read (its size is checked first) and is left out of the
// push, and its pages link back to the original site; the zip download and the
// live site keep every file.
//
// The publish preview names these files beforehand (preview.ts large_files),
// so the limit is never a surprise after the fact.

import { isMediaId } from "@onden/markdown";
import type { BundleFile } from "./githubPages.js";
import { siteWords } from "./siteWords.js";

/** One file up to this size goes to the static host; the margin under the
 *  observed ceiling is there because GitHub does not publish the number. */
export const STATIC_FILE_MAX_BYTES = 30 * 1024 * 1024;

// What shows a file: a player (with its speed button, MediaPlayer, which would
// control nothing without it), or any other element that loads it through `src`
// (a picture, and a PDF written as one).
const SHOWN = String.raw`<(video|audio|iframe)\b[^>]*>[\s\S]*?</\1>(?:<button\b[^>]*\bdata-audio-speed\b[^>]*>[\s\S]*?</button>)?|<[a-z]+\b[^>]*\ssrc="[^"]*"[^>]*>`;
const SHOWN_ELEMENT = new RegExp(SHOWN, "gi");
// A whole link (its opening tag, then what it wraps), or a shown file outside one.
const LINK_OR_SHOWN = new RegExp(String.raw`(<a\b[^>]*>)([\s\S]*?)</a>|` + SHOWN.replace("\\1", "\\3"), "gi");
const MEDIA_ADDRESS = /\b(?:src|href)="[^"]*\bmedia\/([^"/?#]+)([?#][^"]*)?"/i;
// The page head naming a file (social picture, icon): nothing to show, only an address.
const HEAD_ELEMENT = /<(?:meta|link)\b[^>]*>/gi;
const HEAD_ADDRESS = /"[^"]*\bmedia\/([^"/?#]+)([?#][^"]*)?"/gi;

const escapeAttr = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The media id a file of the copy holds ("" for a page or any other file). */
export function mediaIdOf(path: string): string {
  const id = path.startsWith("media/") ? path.slice(6) : "";
  return isMediaId(id) ? id : "";
}

/** The ids of the media files over `maxBytes` among a copy's files (path + size,
 *  as siteBundle.bundleFileSizes lists them — decided before any file is read). */
export function oversizeMediaIds(
  sizes: ReadonlyArray<{ path: string; bytes: number }>, maxBytes: number = STATIC_FILE_MAX_BYTES,
): Set<string> {
  const tooBig = new Set<string>();
  for (const { path, bytes } of sizes) {
    const id = mediaIdOf(path);
    if (id && bytes > maxBytes) tooBig.add(id);
  }
  return tooBig;
}

/** `files` (the bundle about to be pushed) without the media in `tooBig`
 *  (already left unread). In each page a player or picture of one becomes a link
 *  to the file on the live site (`liveOrigin`), and a link to one keeps its words
 *  and points there; for a site with no address, a plain sentence says the file
 *  is missing. Run on the final files, after the copy's address is applied:
 *  retargeting would turn that link into a copy path. */
export function limitStaticFiles(files: readonly BundleFile[], liveOrigin: string, tooBig: ReadonlySet<string>): BundleFile[] {
  if (tooBig.size === 0) return [...files];
  const origin = liveOrigin.replace(/\/+$/, "");
  const liveAddress = (path: string) => `${origin}/api/media/${path}`;
  return files
    .filter((f) => !tooBig.has(mediaIdOf(f.path)))
    .map((f) => {
      if (typeof f.content !== "string" || !f.path.endsWith(".html")) return f;
      const words = siteWords(/<html[^>]*\slang="([^"]+)"/i.exec(f.content)?.[1]);
      const content = f.content.replace(LINK_OR_SHOWN, (element, opening?: string, inner?: string) => {
        const missing = (html: string) => `<span class="md-file-toolarge">${html}</span>`;
        const linkTo = (path: string, html: string) =>
          `<a class="md-file-toolarge" href="${escapeAttr(liveAddress(path))}" target="_blank" rel="noreferrer">${html}</a>`;
        /** The big file `html` names, with its `#page=3` and the like. */
        const bigPath = (html: string) => {
          const [, id, rest = ""] = MEDIA_ADDRESS.exec(html) ?? [];
          return id && tooBig.has(id) ? id + rest : null;
        };
        if (opening === undefined) {
          const path = bigPath(element);
          if (!path) return element;
          return origin ? linkTo(path, words.fileTooLargeLink) : missing(words.fileTooLargeNoLink);
        }
        // Inside a link a file left out is only named: a link cannot hold another.
        const body = inner!.replace(SHOWN_ELEMENT, (shown) => (bigPath(shown) ? missing(words.fileTooLargeNoLink) : shown));
        const path = bigPath(opening);
        if (!path) return `${opening}${body}</a>`;
        return origin ? linkTo(path, body) : missing(`${body} (${words.fileTooLargeNoLink})`);
      });
      const headed = !origin ? content : content.replace(HEAD_ELEMENT, (element) =>
        element.replace(HEAD_ADDRESS, (value, id: string, rest = "") => (tooBig.has(id) ? `"${escapeAttr(liveAddress(id + rest))}"` : value)));
      return headed === f.content ? f : { ...f, content: headed };
    });
}
