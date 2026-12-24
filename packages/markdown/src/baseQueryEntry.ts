// `@onden/markdown/base-query`: what only the server needs to run an onden-base block — its text as a workspace query,
// the link rule its `file.hasLink` uses, and the link pattern a sort by links reads. A named entry, so the root stays
// narrow.
export { baseQuery } from "./basesEval.js";
export { noteLinksTo, WIKILINK_SQL_PATTERN, type LinkTargetNote } from "./text.js";
