// Onden backend custom rule: require-read-gate
//
// The read-side counterpart of the spine's write gate. A WRITE goes through
// mutate(); a READ that fetches content_nodes rows and SERVES them to an actor
// must consult the read policy. The Critical leak this guards (audit #1/#2): a
// site that SELECTs from content_nodes and ships it without a read-policy check
// lets any authenticated actor — a low-role human, or a tag-scoped agent — read
// nodes they shouldn't.
//
// BY-CONSTRUCTION FLIP (2026-06-27): this rule used to watch only `routes/*.ts`
// GET handlers and only check a file *mentioned* a primitive — services,
// agentTools and modules that read content_nodes were entirely outside its view,
// and a file could reference a primitive on one read while leaking on another.
// It now covers the WHOLE backend src tree: every file that reads content_nodes
// (FROM/JOIN — writes go through the spine, not here) must be classified into
// exactly one bucket. A new, UNCLASSIFIED reader is a lint error — it cannot
// silently ship an ungated read. This is the "forbidden unless reviewed" default
// that makes the read gate by-construction rather than by-discipline.
//
//   GATED    — serves node data; routes through a read-policy primitive
//              (canReadNode for single nodes; readableScopeSql / readableNodeIdSet
//              / visibleNodeIdsForActor for lists; restrictRowsToScope; or a scoped
//              `listItems(..., actor)` call).
//              The value is the primitive the file MUST reference — asserted, so a
//              file can't be listed then quietly drop it.
//   INTERNAL — the read is NOT served to an actor: a write-path existence/id
//              lookup, the read-policy CTEs themselves, restore inverse-ops,
//              prune/GC, dispatcher authority checks, attribute/template/tag
//              resolution. Each carries the reason it's exempt.
//   DEFERRED — the public/published surface: node set is opt-in filtered
//              (publishedNodeIds), not per-actor scoped.
//
// Keys are paths RELATIVE TO src/ (basenames collide).

import { usesGate } from "./gateEvidence.js";
import { NOTE_DATA_TABLES, kyselyReadsNoteData, kyselyReadsTable, kyselyReadsWatchedTable } from "./kyselyCalls.js";

// relative path → primitive regex the file MUST reference (serving reads)
const GATED = {
  "services/peerRejoin.ts": /readableScopeSql/, // the list of notes kept before a computer joins again, and the differences shown after: the owner's notes with their text, read through the reader's scope in SQL (readableScopeSql)
  "services/agentTools/readableNote.ts": /readableAmong/,   // the lookup by id or slug: read access decides before a row is picked
  "services/agentTools/listChildren.ts": /readableAmong/,   // children of a readable note/space, ids re-checked before they leave
  "services/agentTools/listSuggestions.ts": /readableAmong/,   // suggestions only of a note the caller can read
  "services/panelChat.ts": /readableScopeSql/, // the info panel's AI chat: the added notes' titles and the sources it names are read through the reader's scope in SQL (and canReadNode before anything is served)
  "services/aiSuggestions.ts": /canReadNode/, // the suggestions of a note are served only after canReadNode; notes are read under the event lock after write_node for deciding/filing, never served
  "modules/importers/shared/identity.ts": /readableScopeSql/, // source list scoped in SQL; identity lookups stay inside import writes
  "services/harness/noteSkills.ts": /readableScopeSql/, // #技能 catalogue: read scope in SQL, then external_ai filter
  "modules/website/publishing/excerptEmbeds.ts": /readableScopeSql/, // 2026-10-29 excerpt embeds: source notes read as the publishing actor (SQL scope); only the excerpt paragraph is copied out
  "services/sync/bootstrap.ts": /readableNodeIdSet/,     // /api/bootstrap payload
  "services/nodeReads.ts": /canReadNode/,                 // per-node GETs (ink versions, history, export row, node row, attributes): each checks canReadNode and answers null when unreadable
  "services/history/recentVersions.ts": /readableNotesSql/, // /recent feed, combined read set pushed into SQL before LIMIT
  "services/history/activity.ts": /readableNotesSql/,    // History: edit counts, a day's notes and agent runs, deleted list; read scope in SQL (deleted: readableTrashedNodeIds)
  "services/history/systemTidies.ts": /readableAmong/,   // 「系統整理」: the passes between two instants, each listing only the notes the actor can read (readableAmong)
  "services/history/agentRuns.ts": /readableNotesSql/,   // agent runs: only notes the actor can read are kept, and the run's times come from those notes' events
  "services/history/pointInTime.ts": /readableNotesSql/, // the notes at an instant: candidates are the caller's readable notes (live: readableScopeSql, deleted: readableTrashedNodeIds); events only of those
  "services/history/rewind.ts": /readableNotesSql/,       // rewind cards and undo: events shown/acted on only for notes the caller can read; writes go through updateNode/trashNode/undeleteNode
  "services/sync/delta.ts": /readableNodeIdSet/,         // sync delta: node/attr/task/edge/pointer upserts and the revocation diff scoped
  "services/sync/membership.ts": /readableNodeIdSet/,    // membership id stream and /sync/nodes projection scoped
  "services/sync/bodies.ts": /readableNodeIdSet/,        // offline body download scoped
  "services/sync/drawings.ts": /readableNodeIdSet/,      // offline drawing download (index + values) scoped
  "services/exportZip.ts": /readableNodeIdSet|readableScopeSql/, // markdown.zip scoped (push-down)
  "services/exportLeftOut.ts": /readableScopeSql/, // counts only: live rows by the read rule, trash by the space rule
  "services/standaloneTasks.ts": /readableScopeSql/, // the task list of the markdown export: scoped (push-down)
  "services/backupRestore.ts": /spaceScopeSql/, // restore preview: which backup ids are taken and readable, scope in SQL; the titles it lists come from the backup
  "services/backupArchive.ts": /vaultIndex/, // full backup: rows from exportZip vaultIndex (read scope pushed down); tag paths read global tag definitions
  "services/tagReads.ts": /canSeeTag/,                   // one tag's definition and delete preview: canSeeTag first, member lists and counts bounded by the read scope
  "services/tagViews.ts": /executeView\(|canSeeTag/, // saved views: rows from executeView (read scope in its SQL); view config via canSeeTag
  "services/noteViews.ts": /readableScopeSql|canReadNode/, // a note's saved views: rows from executeView, child fields cut by the read scope in SQL; the note via canReadNode
  "services/tagMerge.ts": /readableScopeSql|canSeeTag/,  // merge preview counts readable members; both tags via canSeeTag
  "services/tagNameFollow.ts": /readableScopeSql/,         // a tag merge or rename rewrites what names the tag, in notes the actor reads and may write
  "services/tagPacks.ts": /canSeeTag/,                   // pack export of a tag the caller can see (install reads are write-path)
  "services/tagCatalog.ts": /spaceScopeSql\(/,           // tag definitions are global; member counts follow the space read rule
  "services/legacyTagFunctionWrites.ts": /canSeeTag\(/,   // current principal gate, then visible-tag check before any change
  "services/functionRefs.ts": /canSeeTag\(/,             // functionsOf gates each tag; functionIndex serves global tag definitions to callers that gate what they return
  "services/dayLens.ts": /readableNodeIdSet|readableScopeSql/, // day-lens buckets follow node visibility
  "services/eventQuery.ts": /readableNodeIdSet/,          // unreadable event targets redacted
  "services/canvasReads.ts": /readableScopeSql|canReadNode/, // list scoped in SQL; per-canvas read gated
  "modules/rss/itemList.ts": /readableSourceIds/,         // reading list and seen sweeps bounded by the readable source ids in SQL
  "services/boardStore.ts": /readableScopeSql/,  // board cards and graph positions filtered to readable notes
  "services/readPolicy.ts": /readableScopeSql/,  // readableAmong: the live readable subset of given ids, filtered by the read rule itself
  "services/blockRefLookup.ts": /readableScopeSql/,       // [[A#^id]] fallback: the named note and every candidate are cut by the caller's read scope in SQL
  "services/blockLinks.ts": /canReadNode[\s\S]*readableScopeSql/, // 段落連結: the target is read only after canReadNode (a hidden note answers like a missing one); the link count is cut by the reader's scope in SQL
  "services/blockCitations.ts": /readableScopeSql/,        // 被引用 N 次: the asked note and every citing note are cut by the caller's read scope in SQL
  "modules/rss/savedNotes.ts": /readableAmong/,           // the reader's saved note of an article: candidates are the notes carrying the article's identity, and only those readableAmong / canReadRetainedNode lets the reader see are named; savedByAnyoneSql is a count/exists for the sweep and unsubscribe, not served
  "modules/rss/items.ts": /canReadSource/,                // gateItem: one staging item, gated through its source
  "modules/rss/sources.ts": /readableSpaceScopeSql/,      // listSources / getSource: the served source list scoped in SQL by the space rule; findSource is the internal by-id / per-space lookup (D53)
  "modules/rss/subscriptions.ts": /listSources\(/,          // subscription list, OPML export and unseen counts bounded by listSources' read scope (D53)
  "modules/rss/destination.ts": /readableScopeSql/,       // saveDefaults: a default's parent is kept only when readableScopeSql lets the reader see it; tag and destination checks answer ids only
  "modules/rss/links.ts": /listSources\(/,                // answerArticleLink: an article held at the link's address is looked for only in the reader's listSources
  "modules/rss/sourceSpace.ts": /readableSpaceScopeSql/,   // planMove: the owner moves only subscriptions readableSpaceScopeSql lets them see; the setting read and space checks answer ids only
  "modules/review/service.ts": /readableScopeSql/,        // cards and decks pushed through the read scope; grade/state gated by canReadNode (D22; moved from routes.ts)
  "services/harness/scope.ts": /readableNodeIdSet/,       // AI harness gathering bounded by caller read set
  "services/filter/matchSql.ts": /readableScopeSql\(/,     // linksTo: the link targets and the notes scanned are the reader's (readableScopeSql, and the query's own WHERE)
  "services/nodeSearch.ts": /readableScopeSql/,           // search results pushed down
  "services/agentSessionMemory.ts": /readableScopeSql/,    // titles of a session's note and targets only when readable
  "services/tasksStore.ts": /visibleNodeIds/, // a store, not an entry point: the served read (taskRowsForBootstrap) takes the caller's already-scoped visibleNodeIds as a mandatory parameter and filters in SQL; the id lookups serve nothing. (Was /readableNodeIdSet|visibleNodeIdsForActor/, which only a comment satisfied.)
  "services/collectionViewQuery.ts": /readableScopeSql\(/, // runWorkspaceQuery: the actor's read scope in the statement (LIMIT/OFFSET/total count only readable rows)
  "services/agentTools/getNode.ts": /readableNote/,   // agent single-node read: through the one gated lookup below (its tag join only follows a note already read)
  "services/history/noteVersions.ts": /canReadNode/, // one note's versions: canReadNode before any query (unreadable = null); reads note_versions and the stored texts (blobs) of that note
  "modules/slides/deckTools.ts": /readableNote/, // both agent tools take the note through readableNote before slidesDataOf reads its `slides_data` attribute
  "services/agentTools/queryView.ts": /executeTagView\(/, // agent view query: finds the holder tag id only, then the app's own view function (rows bounded by the read scope there)
};

// relative path → documented reason the FROM/JOIN content_nodes is NOT a served,
// actor-facing read (so it's exempt from a read-policy primitive).
const INTERNAL = {
  "spine/aiWrite.ts": "write path of an AI: which space the written notes (and the ends of a written link) are in, to allow or refuse the write; returns nothing of them",
  "spine/noteSlugs.ts": "write path of a slug (a move, a restore, a change bundle): looks up which live note of a space holds a slug, to give the writing note a free one; serves nothing",
  "services/history/bodyEvents.ts": "saveOnDaySql joins content_nodes only to tell a tag's or system note's saves (events) from a note's (versions: spine/noteVersions.ts hasVersionList's rule); the day lens that uses it scopes the notes itself (readableScopeSql); serves nothing",
  "spine/noteVersions.ts": "write path: recordVersion reads the note's node kind (whether it has a version list) inside the write that changes it; its content_nodes read serves nothing (the version lookups are a STORES entry)",
  "spine/stampedMerge/dbRows.ts": "write path of a change bundle (the one taking entry in spine/stampedImport.ts, under the event lock with the stamp triggers standing aside): reads the notes of the bundle's rows to give them their slug; serves nothing",
  "spine/snapshotTables.ts": "the SQL fragments of a stamped snapshot's table list; the reader's scope comes from services/readPolicy.ts snapshotScope (the export gates through it), and the one fragment named here, wholeWorkspace, is a check of a database that is the receiver's own",
  "services/selectionDelivery.ts": "write path: reads the note body only to splice the model's text into the proposal it hands to createSuggestions, which asserts write_node for the agent under the event lock; nothing is served",
  "services/aiSessionStart.ts": "write path: reads the note's space under the event lock AFTER the spine asserted the sender\'s authority (write_node for a selection, read for an info-panel question); only the space id is read, nothing is served",
  "services/agentSessions.ts": "write path: reads the note under the event lock AFTER the spine asserted write_node for the sender (start) or the agent (reply); the text is parsed for a mention or spliced, never served",
  "services/backupRestoreUndo.ts": "undo check of a backup restore: counts its created notes still live, after the space-manager check; serves a number",
  "browser/seedTags.ts": "browser app only (one local person, no other reader): picks the built-in tags to hide, for the write; serves a number, never a row",
  "browser/sampleNotes.ts": "browser app only (one local person, no other reader): personalNoteCount counts the notes the person wrote, for the page's lost-notes mark; serves a number, never a row",
  "services/syncProjection.ts": "workspaceColumnsSql looks the home note's id up only to answer none for a note that is not here (the id travels as its writer wrote it, migration 293); serves the id it already served, no note data",
  "services/nodeTree.ts": "subtree/ancestor id walks (D25); returns ids only, every caller gates or authorizes what it does with them",
  "services/pointers.ts": "write path (D101): reads the pointer target's node_type under the event lock to apply the placement rule (assertParentKind); answers allowed/refused, serves nothing",
  "services/parentKind.ts": "write-path check of a new parent's node_type (T12); answers only allowed/refused, never serves the row",
  "modules/website/index.ts": "library.inUse: an existence probe at the first library run (boot backfill); answers yes/no, serves no node data",
  "modules/daily/index.ts": "library.inUse: an existence probe at the first library run (boot backfill); answers yes/no, serves no node data",
  "services/viewModules.ts": "tag definitions: a tag's module marker, read to refuse applying or merging a view module tag until those tag nodes are removed; serves no node data",
  "services/workspaceModules.ts": "write path: finds or creates the module tag inside the principal-admin import transaction; returns only its id",
  "modules/importers/notion/database.ts": "write path: attachBody reads the item it just created (title, body before the write) to record the inverse patch and run the body pipeline under write_node; serves nothing",
  "services/mediaOwners.ts": "the media rule's reference lookup: which note ids reference a file (oldest first); returns ids only, and every caller decides with canReadNode (mediaAccess) or the published set (publishing/servedSite)",
  "services/nodeUpdate.ts": "edit operation; current state is read under the event lock and node authority, parent references use canPlaceUnder (read + write)",
  "services/sync/rows.ts": "edge/pointer/attribute row helpers for the sync channels; delta.ts and membership.ts filter every row by readableNodeIdSet before serving",
  "services/canvasNodes.ts": "write path: reads back the canvas row it just updated under write_node authority (routes/canvases.ts checked it exists)",
  "modules/tasks/update.ts": "task PATCH: locks the task row under the event lock; read and write authority are asserted before the row is returned (moved from routes/tasks.ts, D13)",
  "services/nodePlacement.ts": "placement rule: a parent existence probe under the event lock, followed by canReadNode and write_node authority; no node content is served",
  "services/tagFields.ts": "tag resolution: loadTagFieldRows reads every live class tag's fields/extends to compute effective (inherited) fields; tag definitions are global, and callers serve fields only for tags they already resolved",
  "services/nodeRowProjection.ts": "SQL fragments only (tag-id and attribute subqueries keyed on a row the caller already gated); callers are bootstrap, sync and GET /nodes/:id, each gated in its own file",
  "services/noteCreate.ts": "create write path; a dry run probes that each requested tag is a live definition under the event lock before the tag-apply authority; serves no node content",
  "services/noteDuplicate.ts": "atomic copy write path; source, parent and direct tags are authorized under the event lock before content is returned",
  "spine/taskIdentity.ts": "SQL identity/scope subject used inside read and write authority; executes no query and serves no content",
  "spine/reservedNodes.ts": "authority lookup: whether a node/tag is the reserved workspace-config pair; returns a boolean to assertAuthority, serves no node data",
  "spine/spaceScope.ts": "the space read rule itself (spaceScopeSql) and id-set/boolean lookups for readPolicy and the spine; serves no node content",
  "services/spaces.ts": "space read rule + shadow comparison: returns id sets and counts for the owner-only shadow report (sample ids only), serves no node content",
  "services/dispatcherQueue.ts": "boot catch-up: asks only whether the note is still live; internal queue worker",
  "modules/rss/fetch.ts": "background feed-fetch/retention worker; reads sources + staging to poll/age them, not served",
  "modules/rss/save.ts": "write path: saving an article after gateItem's read gate; reads the source's tags and the requested note id's existence under the event lock (the reader's own save is found by savedNotes.ts, which reads through the read policy), serves only the saved note's id",
  "modules/rss/sourcePrefix.ts": "reads the article URLs of source ids the caller already gated (subscriptionList's listSources, links.ts after gateItem) to work out each source's prefix; serves only that prefix",
  "modules/rss/staging.ts": "write path: marks staging items seen (a shared-seen space check joins the source note) and links saves; the routes gate each item first, nothing is served",
  "services/eventRestore/tags.ts": "inverse state and preview lookup; restoreEvent/previewRestore assert the tag operation admin gate before invoking",
  "services/eventRestore/restore.ts": "restore inverse-ops; the route asserts authority before calling",
  "services/nodes.ts": "write-path helpers (slug collision / body fetch for an edit)",
  "services/wikilinkEdges.ts": "write path: derives wikilink edges from note text inside the writing transaction; returns the matched target ids/titles to the saving caller only",
  "services/nodeTrash.ts": "write path: the note and its subtree to trash, restore or purge, after delete/write/space-manager authority; the purge preview names the deleted notes only to a manager of their space who can read them",
  "services/purgedContent.ts": "purge internals: what a purged note holds elsewhere (media references, other notes still using a file), read under purgeDeleted's authority; counts only reach the caller",
  "services/contentReferences.ts": "whether any note still names a media file (a purge, the operator's orphan report): file names only, no note data served",
  "services/nodePromote.ts": "write path: existence probe before promote; the returned row is the node just un-hidden under write_node authority",
  "services/tagIdentity.ts": "write path: the tag row locked for a rename/recolor under principal_admin; returns only the tag's own identity",
  "services/tagWrites.ts": "write path: the stored behaviour a tag_schema write replaces, to judge only the hooks it changes; not served",
  "services/nodeAttributes.ts": "attribute projection keyed by a node_id the caller already gated",
  "services/templateExpander.ts": "template-child resolution on the write path",
  "services/tagHierarchy.ts": "tag-tree ancestor/descendant traversal (vocabulary infra)",
  "services/tagShownNames.ts": "tag names (global vocabulary, as services/tagHierarchy.ts): which live tag of a name two share is shown as \"name (2)\"; its callers serve a name only where they already serve the tag",
  "services/blockChildNote.ts": "write path: reads the note under the event lock after write_node, and the notes whose links it rewrites (each rewritten only after write_node on it; their text is spliced, never served); a note is named in a refusal only after canReadNode, the rest are counted",
  "services/blockNodes.ts": "save path: tag names in a note's {…} → class_tag ids; served block rows are only for notes the caller already read-filtered",
  "services/blockMarkerRepair.ts": "system job: reads hidden block nodes and their note body to put a split marker back; serves nothing to an actor",
  "modules/tasks/blockTasks.ts": "save path (B4): the note's own line-made task nodes, read to keep them in step with its task lines inside the note's write; serves nothing",
  "modules/tasks/lines.ts": "write path (B4): the note body of a task's line, read under the task update's lock to tick its box through updateNode; serves nothing",
  "services/tagMembershipWrites.ts": "shared tag membership write operation; target/tag existence reads and both-side authority are checked under the event lock, no node content is served",
  "modules/tasks/scheduler.ts": "scheduled-task lookup by the leader daemon, not served",
  "modules/tasks/create.ts": "task create: checks the host is live and an explicit id is free or already a task the caller can read (canReadNode) under the event lock; serves nothing",
  "modules/tasks/focus.ts": "focus end: reads the task body under the event lock only to give updateNode its merge baseline; updateNode asserts write_node before it saves, a refusal is caught and nothing is served",
  "services/dayNotes.ts": "write path: finds the actor's own day note in their personal space under the event lock and appends to it through updateNode (write_node asserted there); answers whether it wrote, serves nothing",
  "modules/tasks/placement.ts": "place/unplace: reads the task, its note and its line under the event lock after canReadNode / canPlaceUnder / assertAuthority; the row it returns is the task the caller just wrote",
  "services/schemaValidation.ts": "schema lookup to validate a write, not served",
  "services/attributeChange.ts": "retypeGoverned reads the affected notes' tags to retype their stored values (D94); a write path, not served",
  "services/canvasMemberships.ts": "both endpoints (member node AND canvas) filtered to the caller-supplied visible-node set (MB2)",
  "services/embeddings.ts": "embedding bookkeeping over the outbox, not served",
  "services/outbox.ts": "asset-reference lookup for effect reconciliation, not served",
  "services/reservedTags.ts": "reserved-tag id lookup/adoption by role key (task, subscription, workspace-config, page); returns ids only, serves no node content",
  "services/siteConfig.ts": "site-config node lookup (publish settings), not node content",
  // Files that read only the note data tables (node_attributes, blobs, note_versions, node_edges), see NOTE_DATA_TABLES below.
  "db.ts": "giving up an unfinished join deletes every stored text once no workspace is left (discardUnfinishedJoins); serves nothing",
  "modules/importers/markdown/note.ts": "import write path: reads the drawing attributes and the `_published` flag of the note being imported or updated, to decide what to write; serves nothing",
  "services/attributeWrites.ts": "write path: the attribute is read FOR UPDATE under the event lock to decide the write; the conflict revert runs only for a note the actor can read (EVENT_READS: canReadNode); serves nothing",
  "services/backupSystemAttrs.ts": "backup restore write path: reads a restored task's `_task_*` fields to write the difference; serves nothing",
  "services/blobs.ts": "putBlob only inserts; the one `FROM blobs` the scan finds is a comment about the old copy-on-write table",
  "services/bodyEdits.ts": "write path (Eg-walker step 1 edit log): reads note_versions/blobs for this transaction's body versions to record note_body_edits rows inside the root write; serves nothing",
  "services/bodyLineage.ts": "reads a note's versions and their texts to find what two versions come from: the shadow mode (hashes and codes only) and the merge of a note's heads (services/noteMerge, inside the receive that works the view out); serves nothing",
  "services/bodyShadow/checkLog.ts": "background job (Eg-walker shadow mode): reads each edit-log row's parent text to check the row, stores a result code; serves nothing",
  "services/bodyShadow/compare.ts": "background job (Eg-walker shadow mode): reads versions' texts to replay a merge, keeps hashes, codes and flags only; serves nothing",
  "services/bodyShadow/merges.ts": "background job (Eg-walker shadow mode): joins a waiting row's note to its workspace to see whether a bundle is still coming in; serves nothing",
  "services/childAttributes.ts": "write path of a new child note: copies the parent's `child:*` attributes inside the child's creation, whose cascade authorizes the copies; serves nothing",
  "services/edgeWrites.ts": "write path of an arrow: deleteEdge reads the edge it removes (source for the authority, FOR UPDATE under the lock) and mutate() judges write_node on that source before anything is answered but 404 or 409 derived_edge",
  "services/fieldDefaults.ts": "write path of a tag application: which of the tag's field keys the note already holds, so a default never overwrites; serves nothing",
  "services/maintenance/prune.ts": "orphan-blob and ink-chunk GC job: deletes the blobs no version or event names; serves nothing",
  "services/receivedEvents.ts": "receiving side of a peer change bundle: reads the arrows the bundle names before and after it is merged, to write the events a local write would have; serves nothing",
  "services/shownBody.ts": "projection write path: baseTextOf finds the text a head was written over by hash; by decision it needs no gate (a merge's result is made of the heads' own lines, so naming another note's text as a base shows nothing of it; the comment on baseTextOf)",
  "services/systemAttributes.ts": "predicates over one note's own system flags (`_published` kept-off mark, editor storage) on write paths (copy, split, block child); return a mark or a boolean, never the value",
  "spine/stampedImport.ts": "receiving side of a snapshot or change bundle: giveUpHistory removes versions this node was waiting for; serves nothing",
};

// relative path → documented reason it reads content_nodes for the PUBLIC site,
// where the node set is opt-in filtered (publishedNodeIds), not actor-scoped.
const DEFERRED = {
  "modules/website/publishing/servedSite.ts": "serves the public site; node set opt-in filtered at build + serve",
  "modules/website/publishing/snapshot.ts": "builds the publish snapshot from publishedNodeIds (opt-in set)",
  "modules/website/publishing/frozenDesign.ts": "freezes the home page and tag pages for the snapshot: every row is a published note (ANY of the published ids), the saved view runs as the publisher narrowed to them; tag names are shown tags only",
  "modules/website/publishing/publishedSet.ts": "the published node set (opt-in ∩ publicly readable) and the marked-but-left-out list; bounded by the read policy",
  "modules/website/publishing/redaction.ts": "redacts an already-publish-scoped payload; not a fresh read",
  "modules/website/publishing/drawingEmbeds.ts": "publish step: the handwriting (services/noteHandwriting) and `page_text` of a drawing a published note embeds; the drawing is itself published or a source readablePictureSources lets the publisher read (publishedSet.pictureSourceIds, the publisher's read access); the picture of the embedded area leaves, never the note",
  "modules/website/publishing/siteHome.ts": "picks the site home among ids already in the published set; returns ids only",
};

// ── The note data tables ──────────────────────────────────────────────────────────────────────────────
// What a note says also lives in node_attributes (its attributes, the drawing, the PDF text), blobs and note_versions (the stored texts of its
// versions) and node_edges (its arrows). A file that reads one of them is classified as a whole, as the content_nodes readers above are, with a
// reason each. The four tables are read by the id of a note, so no statement of theirs carries a scope of its own: the question is who judged the
// note. Statement by statement enforcement of these tables is NOT done (kyselyCalls.js WATCHED_READ_TABLES and REVIEWED_UNSCOPED_READS stay on
// content_nodes, rss_staging and rss_subscriptions): a new typed read of node_attributes in an already classified file passes lint.
//
// A file that reads one of them is in one of:
//   * GATED / INTERNAL / DEFERRED above, when it reads NO content_nodes (the bucket then says what the file does with these tables);
//   * STORES, below: it reads by ids the caller has already scoped. `callers` names the files that use it (readGuard.test.ts checks each exists
//     and imports the store), `why` says how each of them has judged the note;
//   * NOTE_DATA_COVERED, below: it also reads content_nodes and has its GATED / INTERNAL / DEFERRED entry for that; the entry here says why the
//     same bucket is true of its reads of these tables, decided file by file. A weaker classification must not cover a stronger need: a file whose
//     reads of these tables are served on a caller's say-so is a STORES entry, not a covered one.
// (the tables: kyselyCalls.js NOTE_DATA_TABLES)

// relative path → { callers: files (relative to src/) that use the store and judge the note before they do, why }
const STORES = {
  "services/moveNotes.ts": {
    callers: ["services/sync/delta.ts"],
    why: "what merges did not do as one side had it (how a paragraph starts), of the notes in the set it is given: delta.ts passes the reader's readableNodeIdSet",
  },
  "services/backupHistory.ts": {
    callers: ["services/backupArchive.ts", "services/backupRestore.ts"],
    why: "versions of the notes a backup holds: backupArchive passes ids from vaultIndex (the actor's read scope pushed into SQL, inside withActorReadSnapshot); backupRestore writes history into the notes this restore made, as the owner",
  },
  "services/backupLinks.ts": {
    callers: ["services/backupRestore.ts"],
    why: "restore write path: re-settles the wikilink arrows of the notes this restore wrote, after the owner-only restore authority",
  },
  "services/bodyVersionSql.ts": {
    callers: ["services/nodeReads.ts", "services/nodeUpdate.ts"],
    why: "version key for the current note's body only: getLiveNodeRow checks canReadNode first, and shownBodyVersion runs under the save's write check. Both correlate note_versions with that note and its current generation",
  },
  "services/boardStore.ts": {
    callers: ["routes/canvases.ts", "routes/boards.ts", "services/boardWrites.ts"],
    why: "readSections(boardId): the board's `_canvas_sections` attribute by id. Both routes judge the board first (readCanvas, canReadNode) and boardWrites reads it inside the board's own write; the cards are scoped in this file (readableScopeSql)",
  },
  "services/eventRestore/attributes.ts": {
    callers: ["services/eventRestore/restore.ts"],
    why: "an attribute's current and earlier value for a restore or its preview. restore.ts reads the event first through seenEvent (read authority on the target) and judges the restore authority before it writes",
  },
  "services/filter/sqlClauses.ts": {
    callers: ["services/filter/index.ts"],
    why: "WHERE fragments (EXISTS over node_attributes) for a note filter; the only users, nodeQuery and collectionViewQuery (through filter/index), put them in a statement that carries readableScopeSql",
  },
  "services/history/bodyEvents.ts": {
    callers: ["services/history/activity.ts", "services/history/agentRunUndo.ts", "services/history/pointInTime.ts", "services/history/rewind.ts"],
    why: "bodiesByHash(hashes): a text by its hash alone, whatever note it belongs to (blobs is one table for the whole server). Each caller takes the hashes from events or versions of notes it has scoped first (readableScopeSql, or the run's own notes after the undo's authority); the SQL fragments beside it are ANDed into those scoped queries",
  },
  "services/history/inkChanges.ts": {
    callers: ["services/history/index.ts", "services/history/activity.ts"],
    why: "a note's drawing versions. listInkEdits, inkChangeValues and restoreInkVersion run canReadNode themselves (re-exported by index for routes/nodes.ts); dayInkChanges takes (note, day) pairs that activity.ts already cut to the notes the actor reads (readableNotesSql)",
  },
  "services/history/storedVersions.ts": {
    callers: ["services/history/noteVersions.ts", "services/history/rewind.ts", "services/history/inkChanges.ts", "services/history/pointInTime.ts", "services/history/recentVersions.ts", "services/history/index.ts"],
    why: "a note's versions and their stored texts, by (workspace, note). Every caller has judged the note first: noteVersions (canReadNode), rewind (readableNotesSql), pointInTime and recentVersions (readableNotesSql in the same statement), inkChanges (canReadNode); index re-exports listBodyVersionHeads for nodeReads.listBodyHistoryRows (canReadNode)",
  },
  "services/inkChunks.ts": {
    callers: ["services/nodeReads.ts", "services/attributeWrites.ts", "services/history/inkChanges.ts", "services/eventRestore/attributes.ts", "services/patchedValue.ts", "services/maintenance/prune.ts", "services/eventLog/attributeSnapshot.ts"],
    why: "a drawing value by hash: a `blobs` row, or the note's chunks. The `blobs` side is keyed by hash alone, not by note, so every reader must pass hashes it took from that note's own versions or events after judging the note: nodeReads (canReadNode), inkChanges (canReadNode), attributeWrites and eventRestore/attributes (the event of a note the restore authority or read check passed), patchedValue (node's own history); prune and attributeSnapshot are write and GC paths",
  },
  "services/noteHandwriting.ts": {
    callers: ["modules/review/service.ts", "modules/website/publishing/drawingEmbeds.ts", "modules/website/publishing/handwritingPages.ts"],
    why: "a note's stored handwriting by ids its caller already chose: review cards of notes its statement scoped (readableScopeSql); the published set itself, and embed sources readablePictureSources let the publisher read",
  },
  "services/nodeAttributes.ts": {
    callers: ["routes/nodes.ts"],
    why: "computeInheritedAttributes(workspaceId, nodeId): the ancestors' attributes of a node by id; GET /nodes/:id/inherited-attributes judges the node first (canReadNode). The rollups in the same file scope themselves (readableScopeSql)",
  },
  "services/patchedValue.ts": {
    callers: ["services/nodeUpdate.ts", "services/sync/drawings.ts", "services/attributeWrites.ts"],
    why: "keptText: a text a note's own history names, looked up by hash only among that note's events, so a hash seen elsewhere reads nothing of another note. Callers: the write paths (nodeUpdate, attributeWrites) and sync/drawings (a held copy of a note the actor reads: readableNodeIdSet)",
  },
  "services/pdfText.ts": {
    callers: ["services/textSearch.ts", "services/noteTextForAi.ts", "modules/semantic/indexing.ts", "services/nodeSearch.ts", "services/agentTools/getNode.ts"],
    why: "a note's `pdf_text` attribute by note id, or as a SQL fragment over a note alias. The fragments sit in nodeSearch's statement, which carries readableScopeSql (textSearch only builds pieces for it); noteTextForAi's ids come from harness/scope.ts (canReadNode, readableNodeIdSet); semantic/indexing is a system job; getNode counts pages after readableNote",
  },
  "services/receivedDerivation.ts": {
    callers: ["services/peerAdmission.ts", "services/peerExchange.ts"],
    why: "receiving side of a peer change bundle: reads the attributes of the notes the bundle names, to work out what follows and write events; serves nothing; the bundle was admitted by peerAdmission",
  },
  "services/siteDefault.ts": {
    callers: ["routes/nodes.ts", "modules/website/routes.ts", "services/noteCreate.ts", "services/noteDuplicate.ts", "services/attributeWrites.ts", "services/templateExpander.ts"],
    why: "the site flags (`_published`, its inherited mark) of a parent or a note just made: apply/drop/keepSubtreeOffSite are write paths under the note's own authority, and siteAttributesOf answers the create reply for the note that request made",
  },
  "spine/historyLayer.ts": {
    callers: ["services/stampedSnapshot.ts", "spine/stampedBundle.ts", "spine/stampedImport.ts"],
    why: "the history part of a snapshot or change bundle: every read takes the reader's scope as a ScopeFactory (services/readPolicy.ts snapshotScope) and applies scope.node to the note of each version; content is read by hashes the plan took from those versions. The receiving half is a write path",
  },
  "spine/typingMarks.ts": {
    callers: ["services/nodeUpdate.ts", "modules/collab/rooms.ts"],
    why: "typing marks of a note by id (writer names and counts, no note content): markVersion is the write path inside updateNode's own write; readTypingMarks has no product caller yet, and whoever serves its answer judges the note first",
  },
  "spine/noteVersions.ts": {
    callers: ["services/nodeUpdate.ts", "services/history/inkChanges.ts"],
    why: "resolveVersionKey and loadBodyVersion(noteId, versionId): one version of a note by id, and its full text. nodeUpdate loads it inside the restore's own write (write_node judged by mutate); inkChanges after canReadNode. recordVersion beside them is the write path",
  },
};

// relative path → why its existing GATED / INTERNAL / DEFERRED entry is also true of its reads of the note data tables
const NOTE_DATA_COVERED = {
  "spine/aiWrite.ts": "reads the two note ids of the link being written, for the same space check as its content_nodes read; serves nothing",
  "services/exportLeftOut.ts": "counts only: whether a readable task line carries a date attribute (the same readableScopeSql row); serves a number",
  "modules/importers/shared/identity.ts": "import write path: the hash of the note being imported (its attributes and `_import_*` stamps), read in the import's transaction; serves nothing",
  "modules/rss/destination.ts": "the workspace config note's two default keys (tag and parent ids) place a new saved article; ids for a write, never served as data",
  "modules/rss/savedNotes.ts": "the guid and source attributes of the candidate notes only pick which note is this article's save; a candidate is named only after readableAmong / canReadRetainedNode lets the reader see it",
  "modules/rss/sourceSpace.ts": "the workspace config note's source-space id; the caller then checks that the actor can write there",
  "modules/tasks/scheduler.ts": "system job: re-reads a task's status under its row lock before minting the next occurrence; serves nothing",
  "modules/website/index.ts": "answers whether any note is marked for publishing (a boolean), and which notes a lifecycle change touches (ids)",
  "modules/website/publishing/publishedSet.ts": "flags that decide the published set (`_published`, kept-off marks, drawing attributes), as SQL over the set's candidate rows",
  "modules/website/publishing/snapshot.ts": "arrows between notes of the published set (the snapshot's own set), read for the build",
  "services/agentTools/getNode.ts": "the note's own attributes, read after readableNote returned it",
  "services/agentTools/listChildren.ts": "the pinned flag is a correlated EXISTS on rows the statement already limits to readable children",
  "services/attributeChange.ts": "write path of an attribute change: reads the stored value FOR UPDATE and the rows a re-stamp covers; storedAttributesForJob is a system-job read for pdfPageConversion and restoreInkVersion (after canReadNode)",
  "services/backupArchive.ts": "sidecar rows (arrows, attributes) are read by the ids of vaultIndex, the actor's read scope pushed into SQL",
  "services/dispatcherQueue.ts": "the text the replayed trigger event saved, by the hash in that event (of this note, by this actor); the values in it are written under the actor's write check, nothing is served",
  "services/backupRestore.ts": "attributes only of notes the restore found readable and live (`readable` in planRestore); the media-reference lookup returns the newest creation time of a file, nothing else",
  "services/blockChildNote.ts": "write path of a block's child note: counts the attributes a child holds before it is folded back; serves a number",
  "services/blockCitations.ts": "arrows are joined to the source note inside the statement's read scope",
  "services/blockNodes.ts": "write path of block nodes: after a write, finds which dropped tag notes carry only a marker attribute and no members, to remove them; serves nothing",
  "services/collectionViewQuery.ts": "attribute values for the ids of the page the scoped statement returned, and the sort subqueries correlated to its rows",
  "services/embeddings.ts": "arrows appear only as an exclusion inside the related-notes statement, whose candidate ids are the read set applied before LIMIT, and in the suggestion cleanup; no arrow is served",
  "services/eventRestore/restore.ts": "restore reads the blob of the event it inverts, after the restore authority check",
  "services/exportZip.ts": "aliases and attributes by the ids of the export's own scoped note query (`vaultIndex`); the empty-day-note test is a correlated EXISTS in the same statement",
  "services/harness/noteSkills.ts": "description and output are correlated subqueries on skill rows the statement scopes",
  "services/history/activity.ts": "a correlated EXISTS in the day lens statement, which carries readableNotesSql",
  "services/history/pointInTime.ts": "versions and blobs are read for the candidate notes of a statement that carries readableNotesSql",
  "services/history/recentVersions.ts": "versions are joined to their blobs in a statement that carries readableNotesSql before LIMIT",
  "services/mediaOwners.ts": "the reference lookup returns note ids; every caller decides with canReadNode or the published set. The two SQL fragments (noteTextContainsSql, fieldContainsSql) answer only whether a file is named, for a purge and the orphan report (contentReferences.ts)",
  "services/nodeReads.ts": "ink versions, history rows and attributes are read only after canReadNode on that note; notesWithAttribute and noteTextForJob are system-job reads that return ids",
  "services/nodeRowProjection.ts": "an attribute subquery on a row the caller already gated",
  "services/nodeSearch.ts": "the attribute filter is an EXISTS correlated to rows of a statement that carries readableScopeSql",
  "services/nodeTrash.ts": "counts the attribute rows of the notes a trash action removes; serves a number",
  "services/nodeUpdate.ts": "version restore reads the blob of an event of that note after the note's write authority",
  "services/noteDuplicate.ts": "write path of a copy: the source's attributes, read in the copy's transaction after the caller checked the source",
  "services/outbox.ts": "isLocalOnly: one note's `local_only` flag, a boolean for the enqueue path",
  "services/purgedContent.ts": "erase job: finds the attributes, versions and blobs that name a purged note's content, and deletes them; serves nothing",
  "services/siteConfig.ts": "the site config node's own attributes (publish settings), shipped to members with the workspace's site settings, not note content",
  "services/spaces.ts": "deletes the arrows of a space's notes when it is dissolved; serves nothing",
  "services/standaloneTasks.ts": "task attributes of the ids the scoped task query returned",
  "services/sync/bootstrap.ts": "arrows and attributes are read for returnedNodeIds, the ids of the actor's visible set (both arrow ends must be visible)",
  "services/sync/delta.ts": "arrows and attributes are joined to live notes, and every row is cut by readableNodeIdSet before it leaves",
  "services/sync/drawings.ts": "drawing attributes are cut by restrictRowsToScope(readableNodeIdSet) before they leave",
  "services/sync/rows.ts": "arrow and attribute rows for the sync channels; delta.ts and membership.ts cut every row by readableNodeIdSet",
  "services/tagReads.ts": "value counts only over visibleMemberIds, the members the actor reads",
  "services/tagWrites.ts": "write path of tags: which schema keys already exist, and whether an approved pack installed a tag; serves nothing",
  "services/tasksStore.ts": "task attributes of rows its served read takes from the caller's visibleNodeIds; the empty-text blob probe and the twin-pair lookup serve nothing",
  "services/templateExpander.ts": "write path: the template note's attributes, read while its children are copied",
  "services/wikilinkEdges.ts": "derives and removes the wikilink arrows of a note's body on its write path; aliases are read to resolve a link; serves nothing",
  "spine/taskIdentity.ts": "SQL fragment (an EXISTS on the task status) composed into the statements of its callers; runs no query of its own",
};

// A READ is FROM/JOIN content_nodes — or rss_staging / rss_subscriptions: a
// subscription is a row of a space (readable under the space rule), and a
// staging row is a restricted subscription's article content (readable iff its
// subscription is), so an ungated read of either is the same leak. Writes (INSERT INTO / UPDATE / DELETE)
// go through the spine write gate, not this rule — so they don't count here.
function readsNodesText(src) {
  return /\b(from|join)\s+(public\.)?(content_nodes|rss_staging|rss_subscriptions)\b/i.test(src);
}

// The same reads written with the typed builder (`db.selectFrom("content_nodes")`, `.innerJoin("rss_staging as s", …)`): no FROM/JOIN text,
// so they are found by table name and call (kyselyCalls.js). A file that moved its SQL onto `db` is still a reader.
function readsNodes(src) {
  return readsNodesText(src) || kyselyReadsWatchedTable(src);
}

// A read of one of the note data tables: FROM/JOIN text, or the typed builder (`db.selectFrom("node_attributes")`, `.leftJoin("blobs as b", …)`).
function readsNoteDataText(src) {
  return new RegExp(`\\b(from|join)\\s+(public\\.)?(${[...NOTE_DATA_TABLES].join("|")})\\b`, "i").test(src);
}
function readsNoteData(src) {
  return readsNoteDataText(src) || kyselyReadsNoteData(src);
}

// How a file that reads the note data tables is classified: "STORES", "COVERED" (its content_nodes bucket also covers them), a bucket's name when the
// file reads no content_nodes, or null. A file is in one: a STORES entry that is also a covered one is refused by readGuard.test.ts.
function noteDataClass(rel, src) {
  if (STORES[rel]) return "STORES";
  const bucket = GATED[rel] ? "GATED" : INTERNAL[rel] ? "INTERNAL" : DEFERRED[rel] ? "DEFERRED" : null;
  if (bucket === null) return null;
  if (!readsNodes(src)) return bucket;
  return NOTE_DATA_COVERED[rel] ? "COVERED" : null;
}

// ── domain_events ─────────────────────────────────────────────────────────
// An event row carries titles, body hashes and diffs, so reading the event log
// is a read surface too. Every file that reads domain_events (FROM/JOIN) is
// classified here, separately from the node buckets above: a file can gate its
// node reads and still leak events. A RegExp is the event-visibility primitive
// the file MUST reference (services/eventVisibility.ts, or the node read gate
// when every event is joined to a node it scopes); a string is the reason the
// read is not served to an actor as event data.
const EVENT_READS = {
  "services/history/systemTidies.ts": "lists the system tidy passes between two instants (the saves a pass wrote); each pass keeps only the notes the actor can read (readableAmong), titles only",
  "services/agentSessionGuard.ts": "counts the agent writes in one session's own chain against a limit; serves a number",
  "services/agentSessions.ts": "reply-only check: existence probe over the session's own chain; serves nothing",
  "spine/aiPause.ts": "asks only whether the last AGENT_RUNNER_TOGGLED of one AI switched it off; answers yes or no, serves no event row",
  "services/backupRestoreUndo.ts": "undo check of a backup restore: counts its NODE_CREATED descendants still live; serves a number, never the rows",
  "services/patchedValue.ts": "finds a text kept for ONE note by hash, only among that note's own events, to rebuild a writer's patch base; serves nothing but the writer's own merge input",
  "services/eventChain.ts": "triggered_by chain ids only (D25); callers read the rows and apply event visibility",
  "services/nodeReads.ts": /canReadNode/,                      // one note's ink-version and history events: served only after canReadNode on that note
  "services/eventQuery.ts": /eventVisibleSql/,                 // /api/events: rule pushed into SQL before LIMIT
  "services/inboxQueue.ts": /eventVisibleSql/,                 // governance queue: rule in SQL before the 500 cap
  "services/sync/bootstrap.ts": /eventVisibleSql/,             // bootstrap's recent events; node meta only for returned (readable) nodes
  "services/sync/delta.ts": /readableNodeIdSet/,               // delta: events only drive upserts/deletes of readable targets; cursor is MAX(id)
  "services/sync/membership.ts": "membership version: MAX(id) of the log as a read guard; no event row is served",
  "services/dayLens.ts": /readableScopeSql/,                   // day lens: events joined to content_nodes under the read scope; serves node ids/titles
  "services/history/activity.ts": /readableNotesSql/,          // History: edits joined to content_nodes under the read scope in SQL
  "services/history/agentRuns.ts": /readableNotesSql/,         // agent events grouped into runs, then cut to notes under the read scope; only those notes' events are served
  "services/history/pointInTime.ts": /readableNotesSql/,       // a note's title/body at T: only for notes in the caller's read scope (candidate set in SQL)
  "services/history/rewind.ts": /readableNotesSql/,             // rewind events: cards and undo only for notes the caller can read
  "services/history/storedVersions.ts": "a note's versions read from note_versions; the events it joins are this node's own map (which event recorded a version, whose actor wrote it, whether it won a body conflict) and are never served; every caller gates the note (canReadNode, readableNotesSql)",
  "services/history/bodyEvents.ts": "SQL fragments and the blob lookup for body-changing events; every caller (activity, agentRuns, pointInTime, rewind, noteVersions) scopes the notes itself; serves no event row",
  "services/history/agentRunUndo.ts": "undo/redo markers: the action of this run's latest undo per note id, looked up only for notes of a run already cut to the caller's read scope; no event row is served",
  "services/history/recentVersions.ts": /readableNotesSql/,    // /recent: events joined to content_nodes under the read scope before LIMIT
  "services/history/noteVersions.ts": /canReadNode/,           // one note's versions: canReadNode before any event query (unreadable = null)
  "services/backupHistory.ts": "the backup of the caller's own readable notes: note ids come from vaultIndex (read scope pushed down in SQL), the versions are written to the caller's own archive; the size count is over the same ids and serves numbers",
  "spine/stamps.ts": "the database time of the newest event older than each restore (formerServersField): one timestamp of the workspace, no event row or target served",
  "spine/importedHistory.ts": "dedupe probe over the target note's own already-carried versions (tx_meta.history_import); serves nothing",
  "services/actors.ts": "owner-only actor stats: counts by type and tool, no payload or target served",
  "db.ts": "maintenance DELETE of old events; nothing is served",
  "services/dispatcherQueue.ts": "dispatcher drains its own pending events; internal",
  "services/eventRestore/restore.ts": "restore reads the event it inverts, after the restore authority check",
  "services/contentReferences.ts": "whether a blob or a big drawing's value is still named by any event (a purge's and the orphan sweep's question); hashes only, no event data served",
  "services/eventRestore/place.ts": "order keys and ids of the later events of the one note being restored or previewed, after the event's read gate; serves no event data",
  "services/eventReview.ts": "reviewability probe (agent-authored, target readable via canReadRetainedNode) before a decision; no event data served",
  "services/harness/noteSkills.ts": "EXISTS probe: was the note created by this actor (only their own notes are skills); serves no event data",
  "modules/website/publishing/snapshot.ts": "MAX(id) cursor for the publish snapshot; no event data",
  "services/nodeUpdate.ts": "version restore reads the version it restores (an event of that note) only after the note's write_node authority under the event lock; the body becomes the note's own",
  "services/purgedContent.ts": "a purge reads its notes' events for the blobs they reference and erases them; no event data served",
  "services/attributeWrites.ts": /canReadNode/,               // conflict revert reads its ATTRIBUTE_CONFLICT only for a note the actor can read
  "services/backupExtras.ts": "owner-only restore of the site: MAX(id) of the log as the restored snapshot's event cursor; no event data",
  "services/backupRestore.ts": "restore decides whether a note it wrote was edited since (an existence probe over that note's edit events); serves nothing",
  "services/nodeTrash.ts": "the tx_meta of the delete event that holds one note in the trash, for the undo of that delete; the delete's own metadata, no event row served",
  "services/tasksStore.ts": "whether a task already minted its next occurrence (an existence probe over NODE_CREATED events); serves a boolean",
};

// As for the node tables: a read written with the typed builder (`db.selectFrom("domain_events")`) has no FROM/JOIN text and is a read all the same.
function readsEvents(src) {
  return /\b(from|join)\s+(public\.)?domain_events\b/i.test(src) || kyselyReadsTable(src, "domain_events");
}

// Shared with readGuard.test.ts (the vitest backstop) so the lint and the test
// classify from ONE source of truth and can't drift apart.
export const READ_GATE = { GATED, INTERNAL, DEFERRED, readsNodes, readsNodesText, EVENT_READS, readsEvents, usesGate, STORES, NOTE_DATA_COVERED, NOTE_DATA_TABLES, readsNoteData, noteDataClass };

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Files that read content_nodes (FROM/JOIN) and serve it must consult the read policy, or be classified INTERNAL/DEFERRED with a reason.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename || context.getFilename();
    // Only backend src, excluding tests. Key by path relative to .../src/.
    const m = /[\\/]backend[\\/]src[\\/](.+\.ts)$/.exec(filename.replace(/\\/g, "/"));
    if (!m) return {};
    const rel = m[1];
    if (rel.endsWith(".test.ts") || rel.startsWith("test/")) return {};
    return {
      "Program:exit"(node) {
        const src = (context.sourceCode || context.getSourceCode()).getText();
        if (readsEvents(src)) {
          const rule = EVENT_READS[rel];
          if (rule === undefined) {
            context.report({
              node,
              message:
                `${rel} reads domain_events (FROM/JOIN) but is unclassified. Event rows carry titles and diffs: ` +
                `scope them with eventVisibleSql (services/eventVisibility.ts) and add the file to EVENT_READS, ` +
                `or add it there with the reason the read is not served. See eslint-rules/require-read-gate.js.`,
            });
          } else if (rule instanceof RegExp && !usesGate(src, rule)) {
            context.report({ node, message: `${rel} is listed in EVENT_READS but no longer uses ${rule} (a call or a use; an import or a comment is not enough).` });
          }
        }
        const readsNoteTables = readsNoteData(src);
        if (!readsNodes(src) && !readsNoteTables) return;
        const gated = GATED[rel];
        if (gated && !usesGate(src, gated)) {
          context.report({
            node,
            message: `${rel} is listed GATED but no longer uses ${gated} — the read gate is claimed but missing (an import or a comment is not enough: call it).`,
          });
          return;
        }
        // A reader of content_nodes that only uses the typed builder is classified in test/readGuard.test.ts, which also knows the files not classified yet.
        if (!gated && !INTERNAL[rel] && !DEFERRED[rel] && readsNodesText(src)) {
          context.report({
            node,
            message:
              `${rel} reads content_nodes (FROM/JOIN) but is unclassified. If it SERVES node data, gate it ` +
              `(canReadNode / readableScopeSql / readableNodeIdSet) and add it to GATED; if the read is a ` +
              `write-path/internal lookup, add it to INTERNAL with a reason; public-site reads go in DEFERRED. ` +
              `See eslint-rules/require-read-gate.js.`,
          });
        }
        // The note data tables are judged for SQL text and the typed builder alike, with no list of files not classified yet.
        if (readsNoteTables && noteDataClass(rel, src) === null) {
          context.report({
            node,
            message:
              `${rel} reads node_attributes / blobs / note_versions / node_edges but is unclassified for them. If it reads by ids a caller already ` +
              `scoped, add it to STORES with its callers; if it also reads content_nodes and its bucket covers these tables too, add it to ` +
              `NOTE_DATA_COVERED with the reason; a file that reads none of content_nodes goes in GATED / INTERNAL / DEFERRED. ` +
              `See eslint-rules/require-read-gate.js.`,
          });
        }
      },
    };
  },
};
