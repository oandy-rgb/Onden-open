// The store-bound writers that only screens loaded on use call. They are apart from domainWriters.ts so that
// they stay out of the boot JS: a module is placed whole, so an instance made there is fetched at every start.
// This file is listed in astro.config.mjs (REGISTERS_OWN_STATE_ONLY): re-exporting it from the barrel does
// not pull it into the boot JS. A writer the shell itself calls belongs in domainWriters.ts.
import { domainContext } from "./domainWriters";
import { makeGraphPositionWriter } from "./graphPositionWriter";
import { makeStickerWriter } from "./stickerWriter";
import { makeTagConfigWriter } from "./tagConfigWriter";
import { makeTagSchemaWriter } from "./tagSchemaWriter";

/** A person's stickers: 「存成貼紙」 and the list in settings. */
export const stickerWriter = makeStickerWriter(domainContext);
export const graphPositionWriter = makeGraphPositionWriter(domainContext);
export const tagSchemaWriter = makeTagSchemaWriter(domainContext);
export const tagConfigWriter = makeTagConfigWriter(domainContext);
