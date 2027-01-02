// The version of the SHAPE of replicated data: which units a row has, what a stamp's `saw` and `meta` mean, how a value is written as text,
// what a snapshot or a change bundle carries. Two nodes exchange only when their versions are equal: a snapshot file names it on its first line
// (services/stampedSnapshotStream.ts `hello`), every snapshot page and change bundle names it too, and a receiver that has another one refuses the
// whole thing (`join_data_shape`, `bundle_data_shape`).
//
// BUMP IT when a migration rewrites the shape of replicated data: a column that is a unit changes its type or text form, a unit is added to or
// removed from src/spine/stampedMerge/dbUnits.ts UNIT_SOURCES, the meaning of `saw` or `meta` changes, or a wire type of spine/snapshotSql.ts changes
// in a way an older reader would misread. Do NOT bump it for a migration that only adds a table nobody replicates or an index. A node that is a
// version behind has to take a snapshot (after it is upgraded), never a bundle: that is what the refusal is for.
// 2 (batch 2b-2a): a change bundle carries every table of UNIT_SOURCES and the keys of JSON_SOURCES (scope "stamped" instead of "content_nodes"; a row of another table, the keys of
// a JSON column as `<label>:<field>` texts, and a stamp of a row that is not in the table travel), so a node of version 1 would misread one. A snapshot page is unchanged, but carries the number too.
// 3 (restore renews the node id, migration 214): a snapshot page and the hello of a snapshot stream carry `former`, the ids the source had before it was
// restored, and the stamps of those ids travel as the source's own. A node of version 2 would refuse them one by one (`join_stamp_origin`) instead of saying why.
// 4 (anchors replicated, migration 215): the paragraph anchor table, each note's one anchors unit (note_anchor_places) and block_nodes are stamped tables of UNIT_SOURCES
// (block_node_tags travels with them), and a snapshot carries their stamps
// (spine/snapshotTables.json): a node of version 3 would refuse a bundle's anchor rows as an unknown table and read a snapshot's anchors as rows without stamps.
// 5 (a note's space follows its tree, migration 218): the `space` unit of content_nodes is the space a person WROTE (written_space_id), and space_id is derived
// from the tree after a merge; a snapshot carries both columns. A node of version 4 would merge space_id as the unit and read the `space` stamps of notes under
// a parent as the space they are in: the two would derive different spaces from the same stamps.
// 6 (a snapshot from a node that holds other origins, per-label progress; migration 222): `have`, and a change bundle's `base`, `upTo` and `holds`, are per label and
// origin ({ label: { origin: n } }, spine/stampedBundle.ts Have) instead of one number per origin (the least over every label); a snapshot page and the hello of a
// snapshot stream carry `brought`, the other origins the source holds with those numbers, and a joiner takes stamps of them. A node of version 5 would read a
// per-label header as origins named like labels, and refuse a snapshot's brought stamps one by one (`join_stamp_origin`) instead of saying why.
// 7 (a row that is not on a node keeps only its `*`; no migration): a node that does not hold a row of a table that keeps no values (dbRows.ts `dropFieldUnits`,
// stampedMerge/README 「沒有那一列的欄位跟著 `*`」) stores no field unit of it, so neither its snapshot nor its bundles carry one. The wire types are unchanged, but a
// node of version 6 stores, and sends, a stamp and a head for each field of such a row: the two would hold different units of the same writes for ever, with
// nothing refused.
// 8 (the values a note's text gives it travel, migration 223, batch 4a): node_attributes rows whose source is `markdown` or `frontmatter` are units, carried by a
// snapshot and a change bundle (spine/attributeSource.ts STAMPED_ATTRIBUTE_SOURCES). A node of version 7 holds such a row as no unit: it would make the carried row
// again over its own (a unique clash on (node, key)) and leave it out of what it sends.
// 9 (a note made again: the holder sends again what hangs on it, issue #2019; migration 240): a `*` head may carry `meta.resent` (a holder's copy of the row's
// presence that ranks below every other head: stampedMerge/unit.ts isResent), and the `meta.seen` of a note's permanent delete says what the deleter had seen of
// EVERY row the delete took with the note (its progress of each origin, not only the note's own units). A node of version 8 takes a re-send as a creation and ranks
// it by its clock (a card another node deleted shows again there), and judges a row hanging on the note against the note's own units only: the two would show
// different rows from the same writes, with nothing refused.
// 10 (own-node transport batch 5, migrations 235–237; the number after 9, as each change of the shape takes the next one): a note's
// `slug` is a unit (written_slug, the slug its write chose; the slug a node shows is settled from the units, spine/noteSlugs.ts), and the seven tables a snapshot
// carried with genesis stamps only travel by bundle too (ai_edit_suggestions and their items, actor_prefs, review_states, focus_sessions, block_link_bindings,
// actors: stampedMerge/dbUnits.ts UNIT_SOURCES). Everything of 9 (`meta.resent`, the delete's `seen` of every row it took) holds for those tables too. A node of
// version 9 would refuse those labels (`bundle_scope`) and read a bundle's slug as no unit.
// 11 (older PDF notes converted to pages, services/pdfPageConversion.ts; migration 244 is only its ledger): a node of this version may hold a PDF
// note as `note_pages` + `note_ink` + `pdf_text` with its `pdf_url` and `ink_data` deleted, where a node of version 10 still holds and draws the
// older shape. Only the server converts (proposal pdf-pages-in-note-2026-11-16.md §4.3); a node of 10 that exchanged with it would take the
// deletes of `pdf_url` / `ink_data` against strokes it drew in the older shape (one side deleted, the other changed), so the two do not exchange.
// 12 (a feed article's seen mark travels, migration 253): rss_seen is a carried label, keyed by (feed, person, guid) with one unit `seen`, and its units keep only the
// later write when two nodes contradict each other (stampedMerge/dbUnits.ts `conflicts: "later-wins"`: no head beside the winner is stored or sent). A node of
// version 11 would refuse the label (`bundle_scope`), and one that took it would keep the loser as a conflict head the others do not hold.
// 13 (a body write says what it was made from, migration 250; own-node transport 4b): the stamp of a note's `body` carries `meta.base`, the text the writer made it
// from, and a receiver records it as its event's base. A node of version 12 keeps the key without reading it and records every received body as "base not known":
// the two would keep different lineages of the same writes, with nothing refused. In the same batch (migration 251) a node_attributes row of source `import` (where an
// import found the note) is a unit: a node of version 12 refuses it at the door (`bundle_malformed`, not a source that travels) instead of saying why.
// Also in 13 (one change of the shape for the whole batch; migration 254, own-node transport N11): a note's tag color, kind and presentation are units. A node
// of version 12 reads a bundle's `color`, `type` and `presentation` stamps of a note as no unit of its own and keeps what the creation gave it: the two would show
// different colors and page designs of the same writes, with nothing refused.
// 14 (a sealed space's places reserved, migration 256; docs/architecture/proposals/encrypted-personal-space-reserve-2026-12-03.md batch A; the number after 13, as each
// change of the shape takes the next one, counted on main when it merges): a space has the unit `sealing` (only `none`), and a change bundle's header, every snapshot
// page and the first line of a snapshot stream carry `sealing`, the sealed spaces the package holds (always `{}`): spine/spaceSealing.ts. A node of version 13 ignores
// a header key it does not know, so it would take a later bundle that carries sealed values as plain ones; this one refuses a package without the key, with a sealed
// space in it, with a sealing that is not `none` or with a value written as a sealed envelope.
// 15 (stickers, migration 259; sticker batch 1, docs/architecture/proposals/stickers-2026-12-06.md; the number after 14, counted on main when it merges):
// `stickers` is a carried label of UNIT_SOURCES (units `name`, `set`, `fav`, `deleted`, each `conflicts: "later-wins"`; the content travels with `*`, written once
// at creation) and a snapshot carries its rows. A node of version 14 would refuse the label as `bundle_scope` instead of `bundle_data_shape`, so it could not say
// "upgrade first". A later image type a sticker may carry is a change of this shape too: an older receiver's checkSticker refuses a type it does not know.
// 16 (every stamp says how many stamps its write wrote, migration 260; permanent-delete redesign batch 3, its first part; the number after 15, counted on main when it
// merges): every stamp and head of a change bundle and a snapshot page carries `parts` (spine/snapshotSql.ts WireStamp; genesis none), and a row a package does not
// hold travels as `kind: "life"` with `shredded_key: null` (was `kind: "tombstone"`; spine/spaceSealing.ts shreddedKeyProblem). A node of version 15 sends neither:
// this one refuses its stamps at the door (stampParts.ts partsProblem), and it would refuse this one's life items as an unknown kind.
// 17 (every stamp says which generation of its row it was written in, migration 262; permanent-delete redesign batch 3, its second part; the number after 16, counted on
// main when it merges): every stamp and head of a change bundle and a snapshot page carries `gen`, and a row that hangs on two notes `gen_other` (spine/snapshotSql.ts
// WireStamp; the door: stampParts.ts genProblem). A note made again under its id is a new generation, and nothing of an earlier one is shown on it: no node sends a
// row again (`meta.resent`, which this version refuses at the door), and a creation no longer carries the `seen` of the delete under it. A node of version 16 sends no
// generation (refused here), and would show a card of an earlier generation on a note made again.
// 18 (a row of its own keeps the values of the writes nothing ended, migration 264; permanent-delete redesign batch 4, its first part; the number after 17, counted
// on main when it merges): 7 is undone for rows of their own. A note (a space, a person, a feed…) deleted for good keeps on its stamps, on every node, the writes its
// delete had not held and nobody set aside, values and all (its rescue); a row made again keeps its earlier generations' such writes beside the heads of the one it
// is in, and the writes of a later generation whose creation has not arrived. A stamp of such a row sends its value (`kept`) where it has no row. A node of version
// 17 refuses a kept value there at the door (`bundle_malformed`) and keeps only the `*` of such a row: the two would hold different rescues of the same writes.
// Rows that hang on notes keep the rule of 7.
// 19 (a column that names another row keeps the id its writer wrote, migration 265; permanent-delete redesign batch 5; the number after 18, counted on main when it
// merged): content_nodes.parent_id, block_nodes.task_id / detached_note_id, focus_sessions.task_id, rss_subscriptions.auto_tag_id / default_parent_id and
// spaces.owner_actor_id have no foreign key that empties them, so a change bundle and a snapshot carry the id of a row the sender does not hold as it is (no
// `kept_value.refs` on a `*`, no field stamp that keeps an emptied id: of 18's places that may keep a value, the units a foreign key empties are gone), and a reader
// reads such a row as none. A node of version 18 would refuse to make the row (its foreign key) or empty the column on one node only.
// 20 (a note Onden keeps itself is never deleted for good; permanent-delete redesign batch 6, migration 266 adds a column nobody replicates): a node of this version
// never sends a permanent delete of a system note (services/nodeTrash.ts refuseSystemNotes: Site Config, the workspace-config tag), and a day note or any other row
// with a derived id made again over a permanent delete is a new generation of it (stampedMerge/README). A node of version 19 may still delete Site Config for good
// and send that delete: the node that takes it would lose the workspace settings to a delete this one refuses to make, so the two do not exchange.
// 23 (what a person set aside of a rescue travels, migration 274; permanent-delete redesign batch 4, its third part; the number note-b0 gave it, 20 to batch 6 and 21–22 to
// other batches): a row's `*dismissed` unit (spine/stampedMerge/store.ts DISMISSED: 「不要了」 and 「存成新筆記」) is a stamp of the row like `*`, with heads, no
// value, `meta.items` (generation, field, what was set aside of it) and `meta.after` (the life events it came after), carried in change bundles and snapshot pages;
// the door checks its form (stampedImport.ts keptProblem). The writes it names are ended on every node that holds it (life.ts isEnded), so every node shows the
// same rescue list. A node of version 18 would drop the unit (not a field of the row) and keep showing what a person set aside elsewhere.
// 24 (what a permanent delete held is said per unit, migration 275; permanent-delete redesign batch 4, its fourth part; the number note-b0 gave it): a delete's
// `meta.seen` (a tombstone of a row's `*`) is unit name → per origin the largest number held of that unit in the generation it ends (stampedMerge/life.ts
// DeleteHeld, the core's form), and a note's names the rows that hang on it as units `child:<table>:<row>:<unit>`; it was one number per origin for the whole row
// (a note's widened by its node's progress), which said more than was held. The door refuses the old form (stampedImport.ts lifeMetaProblem). A node of
// version 23 reads the new form as no number per origin, so a delete would end nothing there of what it held: the two would keep different rescues.
// 32 (a tag's claim of a reserved role travels, migration 292): content_nodes has the unit `reserved` (written_reserved_key), and the role a tag has
// (reserved_key) is settled from replicated state on every node. A node of the shape before reads a bundle's `reserved` stamps as no unit of its own and keeps
// the roles it had: the two would show different system tags of the same writes, with nothing refused.
// 33 (a workspace's home note travels, migration 293; A57 of docs/research/sync-stage1-remaining-2026-12-09.md): workspaces has the unit `home`. A node of
// the shape before reads a bundle's `home` stamps as no unit of its own and keeps what it had: the two would show different home notes of the same writes,
// with nothing refused.
// 34 (a note's touch is a unit, migration 295, issue #2554): a note has the unit `touched` (touched_at: the time a write that changed no other counting unit gave
// its `updated_at`), kept as the later of two (dbUnits.ts `conflicts: { touched: "later-wins" }`), and when its stamp is among the newest counting ones the note's
// `updated_at` is its value. A node of the shape before reads a bundle's `touched` stamps as no unit of its own and keeps the time it had: the two would sort
// "recently changed" differently, with nothing refused.
// 35 (a creation says the notes its row hangs on, migration 296; the number note-b0 gave it, after 34): the `*` creation of a row that hangs on
// notes and whose key does not name them (a pointer, a block's tag, a reference, a review card, a suggestion) carries `meta.on`, those notes in the slots of its
// table's `hangsOn` (a pointer: its parent, its target). A node that holds such a row only as stamps (taken while its note was dead there, or from a node that held
// it so) reads its notes from there (SQL sync_held_notes), so a later delete of a note that held the row ends it on every node alike. The door checks its form
// (stampedImport.ts lifeMetaProblem). A node of the shape before keeps `meta.on` as it came but cannot read it: it keeps such a row a delete ended.
// 36 (a note's parent names a generation of that note, migration 297; the owner's rule of 2026-12-09; the number note-b0 gave it, after 35): the `parent`
// unit is the column written_parent_id (a snapshot page carries it), and a note's creation and its `parent` writes say on their meta which generation of the
// parent they named (`parent_gen`, when it is not the first). A note whose parent named a generation that ended shows none, also once the parent is made again
// under its id. A node of the shape before would put such a note under the parent made again: the two would show it in different places.
// 37 (a label carried later is realigned once, own-node transport N3; no migration of a replicated table): a change bundle's header carries `realign`, the labels
// it carries whole, rows that only carry genesis stamps included (spine/stampedBundle.ts realignedLabels): a label a version adds after a device joined is held on
// both nodes as genesis rows that no ordinary bundle sends. A node of the shape before ignores the key and would take such a bundle as an ordinary one: the rows
// only the sender had would be made with nothing to say where they came from, and its centre would never mark the label realigned.
// 38 (a snapshot carries the earlier versions, history-replication batch 3, migration 312; the number note-b0 gave it, after 37): after the rows a snapshot stream has a `rows-done` line, then the
// history part (pages of layer `blobs`, the content by hash, then `history`, the versions with their positions: spine/historyLayer.ts), and its manifest says what
// the history part adds up to. A node of an earlier version would take the rows and refuse the first page of the history part (`join_layer_not_done`) with the join done,
// and a source of an earlier version sends none: the joiner would never learn that versions are missing.
// 39 (a change bundle carries the earlier versions, history-replication batch 4, migration 313; the number note-b0 gave it, after 38): every page of a bundle has a `history` list (the versions the
// receiver lacks, with their content; a drawing's chunks are fetched by hash afterwards), and a Have names the history label `note_versions` beside the carried
// labels, with numbers of its own (they follow the versions' content: spine/historyLayer.ts). A node of version 38 would refuse a request naming that label
// (`bundle_bad_have`), and a sender of version 38 sends no versions: a receiver would take the rows and never learn that versions are missing.
// 40 (a text version carries how it was made, Eg-walker step 1 batch 3, migration 307's table; no migration of its own): a version of a note's text in a
// snapshot's history part or a bundle's `history` may have an `edit`, the row of note_body_edits its minting node recorded (the version it was made on and the
// edits from that version's text: spine/historyLayer.ts THE EDITS). A node of version 39 would refuse such a version (`*_history_shape`: a field the format does
// not have), and a sender of version 39 sends no edits: a receiver would take the versions and never learn how they were made.
// 41 (a written sticker value beats one that only came with a create; stampedMerge/unit.ts `written-wins`, no migration): of a sticker's `name`, `set`, `fav` and
// `deleted`, a value a person wrote now wins over a later creation of the same id (one library file imported on two devices), and a permanent delete over such a
// creation. A node of version 40 keeps the later creation's: the two would show different stickers of the same writes, with nothing refused.
// 42 (migrations 332, 333 and 334, a row made again over its removal; and, with no migration, a shortcut at the top that travels, issue #2615):
//   - a value made again over its removal has seen what the removal had, a removal that replaces an earlier one has seen what that one had, and a removal drops
//     on every node the writes its `seen` names (stampedMerge/rows.ts mergeRow). A node of version 41 does neither: a value just set there goes when the new
//     node's bundle arrives, or the two settle on different values with nothing refused.
//   - a snapshot and a change bundle carry a note_pointers row with no parent, by the target alone. A node of version 41 leaves it out of what it sends while its
//     numbers go past it, and refuses a snapshot that has one (`join_digest_mismatch`): the two would differ for ever with nothing refused. What was left out
//     before the update travels because every change bundle carries the shortcuts at the top (snapshotTables.ts everyBundle).
// 43 (migration 335, a stamp write keeps the stamp row of a write it has not seen; and stampedMerge/rows.ts): a row made again over its removal and a note moved
//   to another space keep an earlier generation's write that sat on the stamp row, where a node of version 42 drops it; a removal drops a write its record says
//   was seen also where the removal itself was ended by the note's delete or is not the standing row, and a `*` creation that stands beside does not hide it;
//   a copy of a creation's value ends with its creation (rows.ts copyEnded: a `*` of its generation replaced the creation, or the note's delete held it). A node
//   of version 42 keeps different writes of the same history, with nothing refused. The same holds of a removal of an earlier generation (its note deleted for
//   good and made again since): what it had seen is no rescue of that generation. A node of version 42 lists it, and can refuse a bundle that carries it.
//   Also 43: a unit keeps its shown generation's heads in the order its caller gives, so a note's `sort` stamp row and `order_key` are the key of the parent
//   shown (rules/place.ts placedSort; migration 349 for rows stored before). A node of version 42 stores a later key of the old parent first, and a node that
//   joins from its snapshot would keep that order for good.
//   Also 43: how much work a text difference may take before the merge calls it a conflict is a count (services/eventLog/bodyPatch.ts MAX_WORK), no longer a
//   second of the clock. A node of version 42 can merge a long note's two versions another way than this one, and a slow one of them than a fast one, with
//   nothing refused. CURRENT_BODY_MERGE_RULE stays: every rule has the count from this version on.
//   Also 43: a note's permanent delete does not name (`meta.seen`) the `*` of a hanging row that was already gone where the note was deleted, so its removal stays
//   on every node (issue #3454; stampedMerge/dbRows.ts holdWhatHangsOnOwnPurge). A delete of version 42 names it: the others drop the removal, take the
//   creation it had replaced from a write made beside it, and hold different stamps from the deleting node for good, with nothing refused.
//   Also 43: an anchor whose quote stands in the merged text as whole lines exactly once is placed there before any look-alike is searched for
//   (services/blockAnchors/mapping.ts moveAnchorFacts). A node of version 42 can place the anchors of the same heads on other paragraphs, so a task or a
//   paragraph's tags would sit on different lines, with nothing refused.
// 44 (merge rules changed after a build of 43 was in use; no migration). A node of version 43 differs with nothing refused in each:
//   - the stamp of a note's `body` may carry `meta.tag_rewrite: true`: the save only rewrote a tag's name (or undid one), so it is nobody's word on the text
//     (harness/noteSkills.ts). A node of version 43 keeps the key without reading it and takes the save as its writer's, which can offer to the AI a skill
//     whose words that person never saved.
//   - stampedMerge/rows.ts and dbUnits.ts shownGenerationFirst: a row that hangs on notes keeps, when its notes' deletes ended every `*` and other units are
//     left, the `*` heads of the nodes that wrote those units or whose writes they had seen (issue #3471; rows.ts mergeRow `carriers`); its columns are written from the
//     generation its notes are in, not from its latest `*` write; and a note two nodes made again takes the creation columns (created_at) of the creation
//     shown, also when a later delete of an earlier generation is the latest `*` write. A node of version 43 keeps different `*` heads, shows the earlier
//     generation's value of such a row, or keeps the other creation's time.
//   - services/blockAnchors: where a paragraph anchor lands when two heads of a note are shown merged (mapping.ts moveAnchorFacts): a paragraph swapped, moved or
//     re-tagged is taken by its own words, and a change at the end of a line is no longer one edit with the lines added under it. A node of version 43 places the
//     anchors of the same heads elsewhere. The edit log (joinNear: false) is derived as before, so stored records read the same.
// 45 (body merge rule 6, no migration). Two things that have to reach every node together:
//   - the views of a note with two heads, and the merge of a save, are by paragraphs with one side's moves (services/noteMerge): a node of version 44 shows
//     the line merge of the same heads, with nothing refused. A build that reaches the rule works its stored views out once more
//     (services/receivedDerivation.ts recomputeShownViews).
//   - a node that gave up the earlier versions, or joined without them, keeps those the merge of the heads reads (historyLayer.ts "THE VERSIONS THAT GO WITH
//     THE HEADS"). A node of version 44 drops them, and would show "needs a decision" where the others show a merge.
// 46 (move records, migration 356). The edit of a version travels with the blocks it moved (historyLayer.ts THE EDITS `moves`). A node of
//     version 45 takes no edit with a field it does not know, and would refuse the whole transfer without saying to update.
// 47 (body merge rule 7, no migration). The merge of a note's heads reads the move records 46 brought (services/noteMerge/recorded.ts): a node of version 46
//     would place a dragged section, and what somebody added at its end, where rule 6 guessed it.
// 48 (body merge rule 8, migration 357). Two writers that dragged one paragraph to different places are merged: whoever dragged it last keeps their place
//     (services/noteMerge/moveClash.ts). The edit of a version travels with what its merge did not do as one side had it (historyLayer.ts THE EDITS
//     `moveNotes`): a node of version 47 asks about such a paragraph, and takes no edit with a field it does not know.
// 49 (body merge rule 9, no migration). The record of a block dragged while the note showed a view of several versions names that view (spine/bodyEditMoves.ts
//     `on`), and the merge reads it (services/bodyLineage.ts movesBetween): a node of version 48 takes no record with a field it does not know.
// 50 (body merge rule 10, no migration). Where the paragraph merge cannot answer, the view asks about the whole text; a node of version 49 merges it by lines.
// 51 (body merge rule 11, migration 359). Where two writers changed different copies of one text (a paragraph, a list item, a divider) both changes stand
//     (services/noteMerge/check.ts fewestShown); a node of version 50 asks about the whole text. An anchor on one of several identical paragraphs is placed
//     by where each copy stood, never by the words alone (services/blockAnchors/copies.ts, behind mapping.ts moveAnchorFacts); a node of version 50 can put
//     the anchor of the same heads on another copy, with nothing refused.
//     A text version travels with whose typing it took in (spine/historyLayer.ts `typingMarks`): a node of version 50 takes no version with a field it does
//     not know.
// 52 (typing delivered with a save, no migration). A typing mark may say its writer ended (spine/typingMarks.ts `end`) and may count no edits: a node
//     of version 51 takes no version whose marks are those.
// 53 (what an AI may do is set per space, migration 362). The unit `permission` of space_members is the composite
//     `permission+ai_write_mode`: a node of version 52 cannot read it and keeps reading the AI-wide `actors.write_mode`, so an AI could
//     write directly there where it only suggests here.
// 54 (an AI reads a space only as its member, migration 364). A node of version 53 also asks the space switch
//     `external_ai`: on the same rows it closes to an AI a space this version opens to it, and it would take an AI
//     added on this side into a space switched off on its side.
// 55 (functions written on a block, no migration). `{{task}}` and `{{review}}` at the end of a line are functions, not text (@onden/markdown
//     blockFunctions.ts): a node of version 54 reads such a line as not a task and puts the task it made in the trash, so the two do not exchange.
// 56 (two more functions, no migration). `{{skill}}` and `{{memory}}`: a node of version 55 reads them as words of the line, so a `{…}` before one is no
//     longer the line's tags there, and it would take away the block rows this version derived.
// 57 (where a paragraph anchor stands, no migration). A task line left in its place that only got, lost or changed the time at its start keeps its anchor
//     (services/blockAnchors/ownWords.ts sameWordsButTime); a node of version 56 loses it where the title is short, so the two would place it differently.
export const SYNC_DATA_SHAPE_VERSION = 57;

/** The body merge rule (services/eventLog/bodyMerge.ts CURRENT_BODY_MERGE_RULE) that every node of a data shape at or above the one named computes shown
 *  bodies with: { rule: the first shape whose every build had it }. A shown body is each node's own view of a note's heads (stampedMerge/body.ts,
 *  services/shownBody.ts), so two nodes on different rules show different text from the same writes, with nothing refused; since nodes exchange only on an
 *  equal SYNC_DATA_SHAPE_VERSION, a rule tied to a shape here is a rule two exchanging nodes share, and a node on another rule is refused whole
 *  (`bundle_data_shape`, `join_data_shape`). So a new rule bumps the shape: it takes the next number, with its own numbered line above that names
 *  "body merge rule <n>", and goes here. Rules 1–3 predate this table: rule 4 (2026-12-06) came while the shape was 14–16 on different branches, and 17 is
 *  the first shape no build of which merged by rule 3; a node below 17 cannot exchange with one of this shape anyway.
 *  Read through bodyMergeRuleAt. Guard: test/guards/bodyMergeRuleGate.guard.test.ts (the rule is here and its shape bumped; mergeBody's output on a fixed
 *  corpus is pinned per rule). */
const BODY_MERGE_RULE_SINCE_SHAPE: Readonly<Record<number, number>> = { 4: 17, 6: 45, 7: 47, 8: 48, 9: 49, 10: 50, 11: 51 };

/** The body merge rule every node of data shape `shape` computes shown bodies with, and the shape it began at; null below the first shape of the table,
 *  above this node's own shape (a newer node may have taken a rule this table does not have yet), or for what is not a shape.
 *    bodyMergeRuleAt(37) → { rule: 4, sinceShape: 17 }      bodyMergeRuleAt(16) → null (rule 3 or 4, depending on the build)
 *    bodyMergeRuleAt(SYNC_DATA_SHAPE_VERSION + 1) → null (the newer node's rule is not known here) */
function bodyMergeRuleAt(shape: unknown): { rule: number; sinceShape: number } | null {
  if (typeof shape !== "number" || shape > SYNC_DATA_SHAPE_VERSION) return null;
  let found: { rule: number; sinceShape: number } | null = null;
  for (const [rule, sinceShape] of Object.entries(BODY_MERGE_RULE_SINCE_SHAPE)) {
    if (sinceShape <= shape && (found === null || sinceShape > found.sinceShape)) found = { rule: Number(rule), sinceShape };
  }
  return found;
}

/** What a refusal of another data shape says after the two shapes: the body merge rule of each, since nodes on different rules would show different
 *  text from the same writes (BODY_MERGE_RULE_SINCE_SHAPE). */
export function mergeRulesOfShapes(theirs: unknown): string {
  const rule = (shape: unknown) => String(bodyMergeRuleAt(shape)?.rule ?? "unknown");
  return `body merge rule ${rule(theirs)} there, ${rule(SYNC_DATA_SHAPE_VERSION)} here`;
}
