// The version of a note's text, as SQL (spine/noteVersions.ts mints versions, services/bodyEdits.ts names one as the version an edit was based on).
// A leaf of SQL text (it imports only the other SQL leaf): the readers that say it (services/nodeReads.ts getLiveNodeRow, services/nodeUpdate.ts a save's answer) take it without the version code.
import { shownMarkdownSql } from "./shownBodySql.js";

// The internal version key can contain the originating device. Send a note-scoped reference to the editor.
// Both reads and writes compute it for the same note_versions row v, after filtering by note, generation and text.
export const EDITOR_VERSION_SQL = "('v:' || encode(sha256(convert_to(v.note_id::text || ':' || v.version_key, 'UTF8')), 'hex'))";

/** The body version a text is, as a column expression: the newest version of the note's text in the generation it is in now, other than a text a conflict put aside,
 *  whose content is exactly `textSql` (an expression of the text the reader is sent: its SHA-256 is the version's `content_hash`, services/blobs.ts). NULL when
 *  the text is no version of the note: a view merged from two heads (services/shownBody.ts), a text this node holds no history of, a note with no version list.
 *  The editor sends it back as `based_on_version` with the text it started from, so its edit is recorded on exactly that version even when two versions hold the
 *  same text (a change undone). "Newest" is the order services/bodyEdits.ts picks a version by when it is given the text alone. `alias` names a row with `id` and
 *  `workspace_id` of a note. Every caller already reads that row through the read policy: this adds one version key to a row the reader is sent, never another row.
 *
 *  The hash and the generation are each computed once for the row (a scalar sub-select that names no column of `v` is evaluated once, an expression in the
 *  filter once for every version looked at): a note with 3,000 versions and no statistics (the embedded database has no autovacuum) is walked by its primary
 *  key, and hashing a 200 KB text for each of them took four seconds. Cost is then the hash of the one text and the note's version rows. */
const bodyVersionOfTextSql = (alias: string, textSql: string): string =>
  `(SELECT ${EDITOR_VERSION_SQL} FROM note_versions v
     WHERE v.note_id = ${alias}.id AND v.unit = 'body' AND v.kind <> 'set_aside'
       AND v.content_hash = (SELECT encode(sha256(convert_to(${textSql}, 'UTF8')), 'hex'))
       AND v.gen = (SELECT sync_note_gen(${alias}.workspace_id, ${alias}.id))
     ORDER BY COALESCE(v.clock_wall, 0) DESC, v.clock_counter DESC NULLS LAST, v.at DESC, v.ordinal DESC LIMIT 1)`;

/** The version of the text the note shows (services/shownBody.ts), over a content_nodes row aliased `n`: what a save's answer says. */
export const SHOWN_BODY_VERSION_OF_N = bodyVersionOfTextSql("n", shownMarkdownSql("n"));
/** The version of `markdown`, over a row of the note's projection (services/nodeRowProjection.ts) aliased `r`, as that row's own text: the text it was sent is the text it names. */
export const BODY_VERSION_OF_ROW_R = bodyVersionOfTextSql("r", "r.markdown");
