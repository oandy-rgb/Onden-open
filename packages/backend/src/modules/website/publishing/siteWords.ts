// The few sentences the static exports write into a page themselves (not the
// note's own text), in the site's language (SiteLocale; any other → English).
// One table, so a new language or wording is one edit.
import { EMBED_DEFAULT_TITLE } from "@onden/markdown";

type Words = {
  /** Title of an embedded video/page that has no alt text. */
  embedTitle: string;
  /** The audio speed button's aria-label. */
  playbackSpeed: string;
  /** A file left out of the static copy: the link to the original site. */
  fileTooLargeLink: string;
  /** The same, for a site with no address to link to. */
  fileTooLargeNoLink: string;
  /** What readers see in place of a link or embed of a note that is not on the site, when the author gave it no
   *  text of its own (redaction.ts, drawingEmbeds.ts). */
  privateText: string;
  /** The alt text of an embedded drawing whose embed has no label (drawingEmbeds.ts). */
  drawingAlt: string;
};

const ENGLISH: Words = {
  embedTitle: EMBED_DEFAULT_TITLE,
  playbackSpeed: "Playback speed",
  fileTooLargeLink: "This file is too large — open it on the original site",
  fileTooLargeNoLink: "This file is too large to be in this copy",
  privateText: "(private)",
  drawingAlt: "Drawing",
};

const BY_LOCALE: Record<string, Words> = {
  "zh-TW": {
    embedTitle: "嵌入媒體",
    playbackSpeed: "播放速度",
    fileTooLargeLink: "這個檔案太大，到原站開啟",
    fileTooLargeNoLink: "這個檔案太大，這個版本沒有附",
    privateText: "（未公開）",
    drawingAlt: "手繪圖",
  },
  ja: {
    embedTitle: "埋め込みメディア",
    playbackSpeed: "再生速度",
    fileTooLargeLink: "このファイルは大きすぎます。元のサイトで開く",
    fileTooLargeNoLink: "このファイルは大きすぎるため、このコピーには含まれません",
    privateText: "（非公開）",
    drawingAlt: "手描きの図",
  },
};

export const siteWords = (locale: string | undefined): Words => BY_LOCALE[locale ?? ""] ?? ENGLISH;

/** The words of the site a payload's presentation belongs to (its `site.locale`, as the overlay or the snapshot froze it). */
export const presentationWords = (presentation: unknown): Words =>
  siteWords((presentation as { site?: { locale?: unknown } } | null | undefined)?.site?.locale as string | undefined);
