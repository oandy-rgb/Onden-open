// What the two ways a share arrives from outside hand over (a posted form, a native file), and what is done with
// several drafts or a fetched page title. Apart from sharePayload.ts so that quick capture's parsing does not
// bring these into the boot JS. PURE, like it.
import { clean, type RawShare, type SharedCapture } from "./sharePayload";

/** Several shares at once (two arrived while the app was closed) as one capture. */
export function mergeShares(shares: SharedCapture[]): SharedCapture | null {
  if (shares.length === 0) return null;
  if (shares.length === 1) return shares[0]!;
  return {
    url: shares.find((s) => s.url)?.url ?? null,
    draft: shares.map((s) => s.draft).filter(Boolean).join("\n\n"),
    // Two shares are two things, not one link.
    bookmarkUrl: null,
    images: shares.flatMap((s) => s.images),
    skipped: shares.flatMap((s) => s.skipped),
  };
}

/** The draft with the page's fetched title above the link: replaces a shared
 *  title (often just the site name) or is added above a bare URL. Only the
 *  link's own paragraph changes: another share merged before it stays. */
export function draftWithTitle(capture: SharedCapture, pageTitle: string | null | undefined): string {
  const fetched = clean(pageTitle).replace(/\s+/g, " ");
  if (!capture.url || !fetched || fetched === capture.url) return capture.draft;
  const lines = capture.draft.split("\n");
  const urlLine = lines.indexOf(capture.url);
  if (urlLine < 0) return capture.draft;
  const paragraph = lines.lastIndexOf("", urlLine) + 1;
  return [...lines.slice(0, paragraph), fetched, ...lines.slice(urlLine)].join("\n");
}

/** A share's form fields (Web Share Target POST, multipart): `title`, `text`,
 *  `url` and any number of `images` files — the names the manifest declares. */
export function rawShareFromForm(form: FormData): RawShare {
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : null;
  };
  const files = form.getAll("images").filter((v): v is File => typeof v !== "string" && v.size > 0);
  return { title: field("title"), text: field("text"), url: field("url"), files };
}

/** A native share's file, as the Android plugin sends it (base64 bytes). */
export type NativeSharedFile = { name?: string | null; mimeType?: string | null; data: string };

/** Decode the Android plugin's base64 file into a File. */
export function fileFromNative(file: NativeSharedFile, index: number): File {
  const binary = atob(file.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], file.name || `shared-${index + 1}`, { type: file.mimeType || "application/octet-stream" });
}
