// `@onden/markdown/base-query`: what running an onden-base block needs beyond the root — its text as a workspace query
// (the server), the conditions it can't run (the app, to name them), the link rule its `file.hasLink` uses, and the
// link pattern a sort by links reads. A named entry, so the root stays narrow.
export { baseQuery, baseUnsupported } from "./basesEval.js";
export { noteLinksTo, WIKILINK_SQL_PATTERN, type LinkTargetNote } from "./text.js";
