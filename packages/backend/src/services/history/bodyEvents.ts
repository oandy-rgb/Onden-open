// What History calls a "save": a NODE_CREATED / NODE_UPDATED / NODE_RESTORED
// event that carries a body_hash (the text itself is in `blobs`). The version
// list, the day's edits, agent runs, "the workspace at T" and rewind all read
// the same events, so the rule for "which events change a note's text" and the
// two lookups built on it (the last body before a cut, the text behind a hash)
// live here and nowhere else. A new kind of body-changing event is added in
// BODY_EVENT_TYPES and every History page sees it.
//
// A drawing's saves are another kind of event (`ink_data` or `board_ink` attribute
// set, inkEventSql): not a body save, but an edit all the same, so the day's
// edits count all of them (editEventSql, startsNewEditSql) and inkChanges.ts compares them.

import { INK_KIND_ATTR, INK_PAGE_ATTRS, type InkKind } from "@onden/markdown/ink";
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { sqlDayStart } from "../../localDay.js";

/** The ui_context of the saves that are a system tidy (systemTidies.ts): History lists them once per pass, not as edits. */
export const SYSTEM_TIDY_CONTEXTS = ["system.block_id_migration", "system.block_id_revert", "system.function_word_rewrite"] as const;

const BODY_EVENT_TYPES = ["NODE_CREATED", "NODE_UPDATED", "NODE_RESTORED"] as const;

/** `alias` is a domain_events row that is a save (changes its note's text). */
export function bodyEventSql(alias: string): string {
  return `${alias}.event_type IN (${BODY_EVENT_TYPES.map((t) => `'${t}'`).join(",")}) AND ${alias}.payload ? 'body_hash'`;
}

/** `alias` is a domain_events row of the kinds a save is that says the note's title or text: a save, or a title changed on another node, whose
 *  received NODE_UPDATED says the title without a body_hash (services/receivedEvents.ts). What "the note at T" reads of a received change. */
export function titleOrBodyEventSql(alias: string): string {
  return `${alias}.event_type IN (${BODY_EVENT_TYPES.map((t) => `'${t}'`).join(",")}) AND (${alias}.payload ? 'title' OR ${alias}.payload ? 'body_hash')`;
}

/** When the change an event records was MADE: for a change taken from another node (spine/receivedEvents.ts), the wall clock of its write
 *  (`tx_meta.written_at`), not when it arrived here; for every other event, when it was recorded. A reader that shows or cuts by the time of a
 *  save reads this, so a received change sits in the place of the list it was written (own-node-transport §2.12.5). Over `e` = domain_events. Not the
 *  day page yet (saveOnDaySql): there a range of `created_at` is what an index serves, and this expression is not (review of PR #1997, round 1,
 *  point 7: 7.8 ms → 38 ms over 200,000 events); an index of received events by the time they were written comes first (spine/stampedMerge/README.md). */
export const EVENT_WRITTEN_AT_SQL = "coalesce((e.tx_meta->>'written_at')::timestamptz, e.created_at)";

/** EVENT_WRITTEN_AT_SQL through the database function of migration 294, which its indexes hold: for a CUT by the written time over many events (pointInTime.ts),
 *  which those indexes serve. Not for a time that is only shown: where no index serves it, the function call costs more per row than the expression
 *  (recentVersions 30 ms to 50 ms over 200,000 events). The two agree on every event (test/receivedEventReaders.integration.test.ts T.pointInTime). */
export const EVENT_WRITTEN_AT_CUT_SQL = "event_written_at(e.tx_meta, e.created_at)";

/** Who wrote a save, as the version list and a backup say it. A version carried in from another workspace is stored with
 *  actor_type 'user' (spine/importedHistory.ts): every reader that looks for AI work by actor_type (the review inbox,
 *  agent runs, the day lens) then leaves it out without a condition of its own; the source's kind rides in
 *  tx_meta.history_import and only the readers that show authorship come here. */
export const versionActorTypeSql = (alias: string): string =>
  `coalesce(${alias}.tx_meta->'history_import'->>'actor_type', ${alias}.actor_type)`;

/** The versions that are a note's own states: its text (or drawing) at a moment, in the order it had them. A `set_aside` version is content the note
 *  NEVER had (the text a conflict put aside, spine/noteVersions.ts): it takes no part in "the text at T", "the latest version", "the one before" or
 *  a day's edits. Every reader of note_versions that answers a question about the note's states ANDs this (`v` = note_versions). */
export { STATE_VERSION_SQL } from "../../spine/noteVersions.js";
/** The states that are an edit someone made on a day: not a set-aside, and not a baseline (the content a note held when its history began is not that day's edit). */
export const EDIT_VERSION_SQL = "v.kind NOT IN ('set_aside', 'baseline')";

/** Who wrote the version, to tell two authors of the same kind apart on this node (`v` = note_versions): the person's id, else the actor of the event
 *  this node recorded the version with (two AI agents, or a session and another, are two authors here, as the event log always said). A version made
 *  on another device has no event here and is told apart by its kind only: the ids of an AI or a session never leave their node (§2.3). */
export const AUTHOR_REF_SQL = `coalesce(v.author_id::text, (SELECT e.actor_id FROM note_version_events ve JOIN domain_events e ON e.id = ve.event_id
    WHERE ve.note_id = v.note_id AND ve.unit = v.unit AND ve.version_key = v.version_key ORDER BY ve.event_id LIMIT 1))`;
/** The saves made on the workspace-clock day `dateExpr` (a SQL `date` expression), as a derived table to put in FROM:
 *  "a note was edited on a day" means this and nothing else — the day lens (services/dayLens.ts) asks it directly; History's per-day lists cut
 *  the same days from their collapsed edits' last save. Columns: workspace_id, target_id (text), target_type, created_at, actor_id (text: the
 *  person's id, else the actor the event recorded the save with, else the kind of author). A note's, board's or tag description's saves are its versions (note_versions); a system note
 *  has none and contributes its save events. `workspace` is a SQL expression (`$1`). `actors`: also say who (the lookup per row is not free). */
export function saveOnDaySql(workspace: string, dateExpr: string, { actors = false }: { actors?: boolean } = {}): string {
  const onDay = (at: string) => `${at} >= ${sqlDayStart(dateExpr)} AND ${at} < ${sqlDayStart(`${dateExpr} + 1`)}`;
  return `(SELECT v.workspace_id, v.note_id::text AS target_id, 'node'::text AS target_type, v.at::timestamptz AS created_at,
                  ${actors ? `coalesce(${AUTHOR_REF_SQL}, v.author_kind)` : "NULL::text"} AS actor_id
             FROM note_versions v JOIN blobs vb ON vb.hash = v.content_hash
            WHERE v.workspace_id = ${workspace} AND v.unit = 'body' AND ${EDIT_VERSION_SQL} AND ${onDay("v.at::timestamptz")}
           UNION ALL
           SELECT e.workspace_id, e.target_id, e.target_type, e.created_at, ${actors ? "coalesce(e.actor_id::text, e.actor_type)" : "NULL::text"}
             FROM domain_events e JOIN content_nodes en ON en.id::text = e.target_id AND en.workspace_id = e.workspace_id
            WHERE e.workspace_id = ${workspace} AND ${bodyEventSql("e")} AND NOT note_version_in_scope(en.node_type, en.source_type)
              AND ${onDay("e.created_at")})`;
}

/** `alias` is a save made before migration 172 moved this note's whiteboard pen layer from `ink_data` to
 *  `board_ink` (board_ink_moves, action 'moved'): its event still says `ink_data`, but the drawing was the
 *  board's. A 'copied' note is ambiguous, so its old saves stay with the handwriting page. An undone move
 *  (restored_at) put the layer back in `ink_data`, so those saves are plain `ink_data` again. */
const movedFromInkDataSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM board_ink_moves m WHERE m.node_id::text = ${alias}.target_id AND m.action = 'moved' AND m.restored_at IS NULL AND ${alias}.created_at < m.moved_at)`;

/** `alias` is a domain_events row that is a drawing save: an ink attribute set (the drawing, content-addressed in
 *  `blobs` by `value_ref`) or removed. Not a "body" event: the text of the note did not change.
 *  `kind` picks one drawing — "handwriting" (`ink_data`, minus the saves that were really the board's before
 *  migration 172), "board" (`board_ink`, plus those) or "note" (`note_ink`, a note's 手寫 tab) — and none means any. */
export function inkEventSql(alias: string, kind?: InkKind): string {
  const action = `${alias}.event_type IN ('ATTRIBUTE_SET','ATTRIBUTE_DELETED')`;
  const key = `${alias}.payload->>'key'`;
  if (!kind) return `${action} AND ${key} IN (${INK_PAGE_ATTRS.map((k) => `'${k}'`).join(",")})`;
  if (kind === "note") return `${action} AND ${key} = '${INK_KIND_ATTR.note}'`;
  if (kind === "board") return `${action} AND (${key} = '${INK_KIND_ATTR.board}' OR (${key} = '${INK_KIND_ATTR.handwriting}' AND ${movedFromInkDataSql(alias)}))`;
  return `${action} AND ${key} = '${INK_KIND_ATTR.handwriting}' AND NOT ${movedFromInkDataSql(alias)}`;
}

/** `alias` is an edit of the note's content, written or drawn: what the day's edits and the "earlier" paging count. A system
 *  tidy (systemTidies.ts) is not an edit of the person's: History lists it once per pass, not once per note. */
export const editEventSql = (alias: string): string =>
  `((${bodyEventSql(alias)} AND coalesce(${alias}.tx_meta->>'ui_context', '') NOT IN (${SYSTEM_TIDY_CONTEXTS.map((c) => `'${c}'`).join(",")})) OR (${inkEventSql(alias)}))`;

/** When each of these notes' content was last edited (written or drawn, editEventSql), by note id; a note History holds no edit
 *  of is absent. What a page may call "updated": `content_nodes.updated_at` also moves for a move, a tag, an import or a
 *  repair, none of which changed what the page says. */
export async function lastContentEdits(workspaceId: string, nodeIds: readonly string[]): Promise<Map<string, Date>> {
  const rows = await sql<{ id: string; at: Date }>`SELECT ed.target_id AS id, max(ed.created_at) AS at FROM domain_events ed
      WHERE ed.workspace_id = ${workspaceId} AND ed.target_id = ANY(${nodeIds as string[]}::text[]) AND ${sql.raw(editEventSql("ed"))}
      GROUP BY ed.target_id`.execute(db);
  return new Map(rows.rows.map((r) => [r.id, new Date(r.at)]));
}

/** Whether anyone but a system job saved the note's text after the note was made (its NODE_CREATED is not a save of this kind;
 *  a system tidy of the text is not a person's text either). The PDF page conversion asks it: a body nobody saved is the text the
 *  upload read (services/pdfPageConversion.ts). */
export async function bodySavedAfterCreation(workspaceId: string, noteId: string): Promise<boolean> {
  const rows = await sql<{ one: number }>`SELECT 1 AS one FROM domain_events e
     WHERE e.workspace_id = ${workspaceId} AND e.target_type = 'node' AND e.target_id = ${noteId}
       AND ${sql.raw(bodyEventSql("e"))} AND e.event_type <> 'NODE_CREATED' AND e.actor_type <> 'system' LIMIT 1`.execute(db);
  return rows.rows.length > 0;
}

/** A boolean over window `w` (the note's saves, oldest first): this save starts a new edit. A run of saves
 *  to one note by one actor, none more than 5 minutes after the one before, is one edit; creating, restoring
 *  and removing a drawing are edits of their own. Typing and drawing both continue an edit. */
export function startsNewEditSql(w: string): string {
  return `(lag(created_at) OVER ${w} IS NULL
          OR created_at - lag(created_at) OVER ${w} > interval '5 minutes'
          OR actor_id IS DISTINCT FROM lag(actor_id) OVER ${w}
          OR event_type NOT IN ('NODE_UPDATED','ATTRIBUTE_SET') OR lag(event_type) OVER ${w} NOT IN ('NODE_UPDATED','ATTRIBUTE_SET'))`;
}

/** SQL (text, for two text expressions): the save that turned the text `before` into `after` replaced it, i.e. less than half of `before` is still
 *  there. Judged by up to about 32 pieces of `before` (8 characters, shorter for a text under 16) looked up anywhere in `after`, so moved text counts
 *  as kept. A text under 8 characters is never "replaced": that is a word still being typed. The first conditions only spare the lookup where half is
 *  plainly still there (typing at an end, one edit in place). */
export function replacesSql(before: string, after: string): string {
  const length = `length(${before})`;
  const piece = `least(8, ${length} / 2)`;
  const same = (end: "left" | "right", part: number) => `${end}(${before}, ${length} / ${part}) = ${end}(${after}, ${length} / ${part})`;
  return `CASE
    WHEN ${before} IS NULL OR ${after} IS NULL OR ${length} < 8 OR ${same("left", 2)} OR ${same("right", 2)} OR (${same("left", 4)} AND ${same("right", 4)}) THEN false
    ELSE (SELECT count(*) FILTER (WHERE strpos(${after}, substr(${before}, piece_at, ${piece})) > 0) * 2 < count(*)
            FROM generate_series(1, ${length} - ${piece} + 1, greatest(${piece}, ${length} / 32)) AS piece_at)
  END`;
}

/** A scalar subquery: what `pick` (an expression over the event `p`) is for `node`'s last event of a kind
 *  before a cut, or NULL when there is none. `workspace` and `node` are SQL expressions (`$1`, `x.node_id`);
 *  the cut is an instant (`time`: events strictly before it) or an event id (`eventId`: a smaller id). */
function lastBeforeSql(pick: string, kind: (alias: string) => string, workspace: string, node: string, cut: { time: string } | { eventId: string }): string {
  const [where, order] = "time" in cut
    ? [`p.created_at < ${cut.time}`, "p.created_at DESC, p.id DESC"]
    : [`p.id < ${cut.eventId}`, "p.id DESC"];
  return `(SELECT ${pick} FROM domain_events p
            WHERE p.workspace_id = ${workspace} AND p.target_id = ${node} AND ${kind("p")} AND ${where}
            ORDER BY ${order} LIMIT 1)`;
}

/** The body_hash of `node`'s last save before a cut (NULL: it has none). */
export const lastBodyHashBeforeSql = (workspace: string, node: string, cut: { time: string } | { eventId: string }): string =>
  lastBeforeSql("p.payload->>'body_hash'", bodyEventSql, workspace, node, cut);

/** Body text by hash; a hash whose blob is gone is missing from the map. */
export async function bodiesByHash(hashes: string[]): Promise<Map<string, string>> {
  if (hashes.length === 0) return new Map();
  const rows = await db.selectFrom("blobs").select(["hash", "content"]).where(sql<boolean>`hash = ANY(${[...new Set(hashes)]}::text[])`).execute();
  return new Map(rows.map((b) => [b.hash, b.content]));
}

