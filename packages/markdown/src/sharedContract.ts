import { NODE_TITLE_MAX } from "./noteLimits.js";

/** Text as a database can keep it, where it is cleaned rather than refused (the sticker library import, both sides). */
export { storableText } from "./noteLimits.js";
import { compareText } from "./childOrder.js";
import type { InkShapeKind } from "./inkFormat.js";

// Values the server and the app must agree on, written once. Each used to be
// defined on both sides with a "keep equal to ..." comment (and, for the
// password rules, a test that read the other package's source). They are
// plain data, so the one definition lives here and both sides import it;
// guards/crossPackage.guard.test.ts fails if a side defines one again.

// The sync wire formats (compact bootstrap, readable-set digest) are in the
// file next to this one; they are part of this contract.
export * from "./syncProtocol.js";

/** The one order of saved tabs (`collection_views`, a tag's and a note's): `pin_order`, then name by code unit (the same on the
 *  server and in a browser of any language). The tab row, the server's lists and noteHandwriting (which tab a note opens
 *  on) all sort with this. */
export function byPinThenName<T extends object>(a: T, b: T): number {
  const x = a as { pin_order?: unknown; name?: unknown }, y = b as { pin_order?: unknown; name?: unknown };
  return (Number(x.pin_order) || 0) - (Number(y.pin_order) || 0) || compareText(String(x.name ?? ""), String(y.name ?? ""));
}

/** The note attributes noteHandwriting decides from (with the note's tab records). */
export const NOTE_HANDWRITING_ATTRS = ["ink_data", "note_ink", "note_pages", "pdf_url"] as const;

/** The module id of the tasks module; also the function id a task node references (function_refs). */
export const TASKS_MODULE_ID = "tasks";

/** The namespace a day note's id is derived in: uuid v5 of `dayNoteIdName(space, day)` here.
 *  Every device — and the server, when it starts a day note — derives the same
 *  id for one (space, day), so two that start the same day offline send the
 *  same create and the server keeps one. A random v4, never change it: existing
 *  day notes are found by this derivation. Migration 147 repeats it in SQL. */
export const DAY_NOTE_NAMESPACE = "6f0b7a52-3c1e-4d5a-9a3e-2b8f4c7d1e60";
/** What the id is derived from: the space and a day (YYYY-MM-DD) — or, for a
 *  space's note that holds tasks which have no day, `TASKS_NOTE_TITLE`. */
export const dayNoteIdName = (spaceId: string, day: string): string => `${spaceId}/${day}`;

/** The namespace the id of the note made from an external calendar event is derived in (uuid v5 of
 *  `externalEventNoteIdName(eventId)`): the same on every device, so opening the event again finds that note. A random
 *  v4, never change it or the namespace-and-name text below: every note already made from an event is found by this id. */
export const EXTERNAL_EVENT_NOTE_NAMESPACE = "7c1f2a9e-5b3d-4e8a-9c46-2d0b1a8f6e53";
export const externalEventNoteIdName = (eventId: string): string => `external-event:${eventId}`;
/** The namespace the ids of things Onden makes by itself are derived in (migration 201): the capture and skills tags, the
 *  site-settings tag and note, a workspace's default and system spaces, a person's personal space, the next occurrence of
 *  a recurring task, an RSS article and a tag a person makes. uuid v5 of `derivedIdName(...)` here, the same mechanism as a day note's id
 *  (`DAY_NOTE_NAMESPACE`): two devices that each make one of these while offline make it with the same id, so a merge
 *  sees one row. A random v4, never change it: existing rows are found by this derivation. Migration 201 repeats it in SQL
 *  (`onden_uuid5`). */
export const DERIVED_ID_NAMESPACE = "c3a1f0d2-7b64-4e19-8d35-5a0e9b2f6c47";
/** What each derived id is made from. The first word says what the row is for; the rest is what makes it the only one:
 *  the workspace (or the space, the actor, the series, the feed). The strings are part of the contract — migration 201
 *  and `derivedIdName` must give the same text. */
export const derivedIdName = {
  moduleTag: (workspaceId: string, module: string): string => `module-tag/${module}/${workspaceId}`,
  reservedTag: (workspaceId: string, key: string): string => `reserved-tag/${key}/${workspaceId}`,
  siteConfigNote: (workspaceId: string): string => `site-config-note/${workspaceId}`,
  systemSpace: (workspaceId: string): string => `system-space/${workspaceId}`,
  defaultSpace: (workspaceId: string): string => `default-space/${workspaceId}`,
  personalSpace: (workspaceId: string, actorId: string): string => `personal-space/${workspaceId}/${actorId}`,
  /** The occurrence a recurring task makes when `previousOccurrenceId` is completed or missed: one successor per occurrence. */
  taskSuccessor: (previousOccurrenceId: string): string => `task-successor/${previousOccurrenceId}`,
  /** An article of a feed, by the feed's subscription and the article's own identity (its guid). */
  rssArticle: (subscriptionId: string, guid: string): string => `rss-article/${subscriptionId}/${guid}`,
  /** The note a saved RSS article becomes, by the space it is made in (a private space is one person's, so one per person;
   *  a shared space has one for all its members). Not a migration's: only notes saved after it carry this id. */
  rssSavedNote: (spaceId: string, subscriptionId: string, guid: string): string => `rss-saved-note/${spaceId}/${subscriptionId}/${guid}`,
  /** A sticker imported from a library file, by the person, the library (the file's `source`, else its name) and the item: the same file imported
   *  twice, or on two devices, makes the same rows (stickers proposal §7.4). */
  importedSticker: (workspaceId: string, actorId: string, library: string, item: string): string => `imported-sticker/${workspaceId}/${actorId}/${library}/${item}`,
  /** The paragraph row (block_nodes) of an anchor: two nodes that each make the row for the same anchor make the same row (anchors proposal 2026-11-16, step 3). */
  blockNode: (workspaceId: string, anchorId: string): string => `block-node/${workspaceId}/${anchorId}`,
  /** A tag a person makes, by its place, its name and who makes it (the owner's decision of 2026-12-09, issue #2553): ONE person who makes 「期中考」 under one
   *  parent on two devices before they exchange makes ONE tag, and the merge joins what each device wrote on it field by field. Two people make two tags (the
   *  rule for that is not done: the unique index on live tag names refuses such a bundle). `name` as stored (NFC, exact case: that index compares it so);
   *  `parentId` null at the root; `creatorId` the maker's actor id. Taken already on this device (a tag of that name trashed, or renamed since): a random id,
   *  as a day note does. */
  tag: (workspaceId: string, parentId: string | null, name: string, creatorId: string): string => `tag/${workspaceId}/${parentId ?? ""}/${creatorId}/${name}`,
};
/** The title of the note a space's tasks with no day are written into. */
export const TASKS_NOTE_TITLE = "任務";

/** The statuses a task may be set to; todo and doing are "open". `later` is the
 *  old "parked": an older client may still send it, and the write makes it todo +
 *  someday; the agenda never reports it. */
export const TASK_STATUSES = ["todo", "doing", "waiting", "later", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Roles of the system-reserved tags (key → the title a new one gets). A tag's
 *  `reserved_key` is one of the values, whatever the tag is titled. (#task was
 *  reserved until migration 135.) */
export const RESERVED_TAGS = { config: "workspace-config", page: "page" } as const;
export type ReservedTagKey = (typeof RESERVED_TAGS)[keyof typeof RESERVED_TAGS];

/** The reserved attribute keys a task keeps its state under (a note that was once a task by its tag keeps its values). */
export const TASK_ATTR = {
  status: "_task_status",
  /** YYYY-MM-DD: the day to do it (migration 135: was `_task_due`). */
  when: "_task_when",
  /** "true": do it in the evening of `when`. Only meaningful with a `when`. */
  evening: "_task_evening",
  /** "true": no day, do it whenever (parked). Migration 135: was status `later`. */
  someday: "_task_someday",
  /** YYYY-MM-DD: the last day it may be done. */
  deadline: "_task_deadline",
  recur: "_task_recur",
  /** fixed | after (absent = fixed): see modules/tasks/recurrence.ts. */
  recurMode: "_task_recur_mode",
  /** ISO instant, or a wall-clock YYYY-MM-DDTHH:MM[:SS] in the workspace's zone. */
  remindAt: "_task_remind_at",
  /** HH:MM: the clock time it starts, written at the start of its line (taskTime.ts). */
  time: "_task_time",
  /** HH:MM later than `time`: when it ends. Only meaningful with a `time`. */
  until: "_task_until",
  /** ISO instant the status last became done; absent while it is not done. */
  doneAt: "_task_done_at",
  /** The list of times of a task planned more than once (taskSpans.ts). */
  times: "_task_times",
} as const;

/** The reserved attribute a note keeps its place under: `{"name","lat","lng","url"?}` as JSON (place.ts reads and
 *  writes it). The note's own, like `_pinned`: no tag or field is made for it. Never published (the website leaves it
 *  out), never shown to an AI by default (services/harness/aiWithheld.ts); a backup and the Markdown export keep it. */
export const PLACE_ATTR = "_place";

/** The reserved attribute keys of a note's weekly time slots (noteSchedule.ts; decision
 *  docs/decisions/weekly-timetable-note-attribute.md). `schedule`: the slots, a NoteSchedule as JSON. `classNote`: on a
 *  note made by 「開今天的課堂筆記」, which course note's slot and day it is for (classNoteKey), so the button finds it again
 *  whatever its title. */
export const SCHEDULE_ATTR = {
  schedule: "_schedule",
  classNote: "_class_note",
} as const;

/** Edge types a published page renders. The server's snapshot query takes
 *  exactly these; the app's `isPublishedEdge` applies the same rule. */
export const PUBLISHED_EDGE_TYPES = ["knowledge_link", "suggested_link", "nav_link"] as const;

/** The note's own say on the site: `_published` 'false' is 「不發布」, 'true' is 「發布」. */
export const PUBLISHED_ATTR_KEY = "_published";
/** Set (value 'true') next to a 「不發布」 that nobody chose on this note: it was
 *  made under a note that was kept off the site and took that as its default
 *  (newNoteSiteDefault). Any later write of `_published`, 「放回網站」 included,
 *  removes it, so a 「不發布」 still carrying it is always the inherited one. */
export const KEPT_OFF_BY_PARENT_ATTR_KEY = "_published_by_parent";

/** The one rule for whether a NEW note starts kept off the site because of where
 *  it is made (owner 2026-11-13): when its direct parent is 「不發布」 it is too.
 *  Only the direct parent counts: a note put back (「放回網站」) under a kept-off
 *  one makes its own children publish as usual. Returns the attributes to give
 *  the new note, or null. Existing notes are never re-judged, and moving a note
 *  does not apply this. The server writes them (createNote); the app predicts
 *  them offline with this same function, so the two cannot disagree. */
export function newNoteSiteDefault(parentAttrs: Readonly<Record<string, string>> | null | undefined): Record<string, string> | null {
  return parentAttrs?.[PUBLISHED_ATTR_KEY] === "false"
    ? { [PUBLISHED_ATTR_KEY]: "false", [KEPT_OFF_BY_PARENT_ATTR_KEY]: "true" }
    : null;
}

/** Over this much of the drawings' earlier versions (their chunks, manifests and the blobs only they name), the browser version taking a file from another
 *  device keeps the earlier versions of text only (the backend decides, spine/stampedImport.ts applyHistoryPage; the screen estimates the room it needs with it). */
export const BROWSER_INK_HISTORY_LIMIT_BYTES = 50 * 1024 * 1024;

/** Most notes one "rewind the workspace to a day" may touch. */
export const REWIND_MAX_NOTES = 2000;

/** Most changes one hand-back to a live-editing room may carry (an editor that lost the room gives back what it had not seen
 *  confirmed): the server reads no more (backend modules/collab/routes.ts), and the page reads the note itself instead of
 *  asking with more (frontend lib/data/roomLeave.ts). */
export const HANDBACK_MAX_UPDATES = 2000;
/** The most updates one request of typing in a live-editing room may carry. */
export const TYPING_MAX_UPDATES = 200;
/** How many earlier writers one delivery of typing may name as taken over from (`typing.after`). */
export const TYPING_AFTER_MAX = 64;

/** Rows a published tag page lists (the studio preview cuts at the same number). */
export const TAG_PAGE_ROWS_MAX = 100;

/** The longest search text the server answers (UTF-16 units; the AI tool's `searchNodes` has the same bound). The client cuts what a person pastes
 *  to this before asking, so the search still works on its first words; the server refuses longer with `search_query_too_long`. */
export const SEARCH_QUERY_MAX_CHARS = 200;
/** How many notes one search answers, and how many when the person asked to see all of them (`?all=1`). A list that
 *  reaches its limit may be cut off, and says so. */
export const SEARCH_RESULT_LIMIT = 30;
export const SEARCH_ALL_LIMIT = 500;

/** The MEANING (embedding) search is asked for text of at least this many graphemes: one character is not a meaning, and every
 *  key typed would cost a model call. Only the meaning search: the exact search answers any text of one grapheme or more
 *  (backend TextSearchEngine.build), and the same constant decides on the server (semantic route) and in the client (which skips the request). */
export const SEMANTIC_QUERY_MIN_GRAPHEMES = 2;

/** Password length the sign-up form states and the auth config enforces. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** Longest names, in UTF-16 units, the server accepts and the inputs allow:
 *  a tag, a saved view, a shared space, a task title (a note's own title limit is
 *  NODE_TITLE_MAX, noteLimits.ts). An input whose `maxLength` is smaller than the
 *  server's would cut what the agent tools and imports can write. */
export const TAG_NAME_MAX = 200;
export const VIEW_NAME_MAX = 80;
export const SPACE_NAME_MAX = 80;
/** The name the database gives a personal space when it makes one (the `actors_sync_spaces` trigger): not a name
 *  somebody chose, so the app words such a space itself (frontend lib/spaces.ts `spaceLabel`). */
export const UNNAMED_PERSONAL_SPACE = "personal";
/** The words the app calls an unnamed personal space, in both its languages (and the stored one). Typed as its name they
 *  take the name back: stored as written they would stay after the space stopped being what they say. */
const UNNAMED_PERSONAL_SPACE_WORDS = new Set([UNNAMED_PERSONAL_SPACE, "only me", "my space", "只有我", "我的空間"]);
export const personalSpaceNameToStore = (typed: string): string =>
  UNNAMED_PERSONAL_SPACE_WORDS.has(typed.trim().toLowerCase()) ? UNNAMED_PERSONAL_SPACE : typed;
export const TASK_TITLE_MAX = NODE_TITLE_MAX;
/** A followed calendar's name (external_calendars; the table's CHECK in migration 160 says the same). */
export const EXTERNAL_CALENDAR_NAME_MAX = 60;
/** A saved pen preset's name, in characters (the pen presets in an account's preferences; the field in the toolbar and the stored list use the same limit). */
export const INK_PRESET_NAME_MAX = 24;
/** Files added to one question in the AI tab, the length of such a file's name, and a PDF's or a text file's size there:
 *  a PDF with its text stays under MAX_REQUEST_BYTES (mediaTypes.ts). */
export const QUESTION_FILES_MAX = 3;
export const QUESTION_FILE_NAME_MAX = 200;
export const QUESTION_PDF_MAX_BYTES = 15 * 1024 * 1024;
export const QUESTION_TEXT_MAX_BYTES = 1024 * 1024;
/** An AI's name, and the name of one of its connections (a kept key's label, a connection code's name). */
export const AI_NAME_MAX = 80;
/** A device's name as the owner's phone shows it when it asks to be added, and as the device list keeps it (sync_peer_requests and sync_peers: the CHECK
 *  of migrations 233 and 234 says the same, and peerPairing.integration.test.ts compares them). */
export const DEVICE_NAME_MAX = 80;
/** What a device last saw of its exchanges with its server (backend services/peerSchedule.ts hubSyncOf; the desktop's Settings › My devices, frontend
 *  lib/peerStatus.ts). `refusal` is a server code that only picks the sentence the screen shows; it is never shown. Times are ISO strings.
 *    never     joined, no exchange yet          synced    the last one went through
 *    retrying  no answer; tried again by itself waiting   refused for a reason that may end by itself; asked again by itself
 *    stopped   refused for a reason the owner has to act on; nothing runs by itself until a sync by hand goes through */
export type PeerHubSync = {
  standing: "never" | "synced" | "retrying" | "waiting" | "stopped"; lastSyncAt: string | null; refusal: string | null; nextTryAt: string | null;
  /** The titles of the notes the server's last bundle got stuck on here (backend services/stuckBundle.ts; "" for a note without one), while the last refusal is
   *  `bundle_derivation_failed` and it was this computer that could not take it; null otherwise (the server could not take this computer's: `refusal` alone). */
  stuckOn: string[] | null;
  /** From when the server takes this device's changes, while it refused them as ahead of its clock and they are this device's own (its clock ran ahead, then was
   *  set right: backend services/peerJoin.ts); null otherwise. ISO, a time on the server's clock, which may differ a few minutes from this device's. */
  waitUntil: string | null;
  /** How many things this device changed that its server does not hold yet (backend services/peerSchedule.ts unsentOf): each note, tag, space, setting… whose
   *  latest write here the server has not taken, counted once however often it changed (a note edited ten times is one; a note and its tag are two). Counted
   *  against what the server said it took in the last exchange that went through; before the first, every change made here counts. 0: everything is sent. */
  unsent: number;
  /** Referenced attachments that failed to copy in the last round and are tried again at the next exchange (backend services/mediaReplication.ts). */
  mediaPending?: number;
  /** Referenced attachments both sides hold with different bytes: neither was changed, and trying again changes nothing. */
  mediaDiffering?: number;
  /** Why the whole last attachment round failed (the notes exchange itself succeeded); null when it ran to its end. The code of the server's refusal when it was one (`peer_*`, the same as for the notes), else a message. */
  mediaError?: string | null;
};
/** One of the owner's devices on the server's list (backend services/peerAdmission.ts listMyDevices; frontend settings/MyDevicesSetting.tsx). `id` is only the
 *  handle of its buttons, never shown; `refusal` only picks a sentence. */
export type PeerDevice = {
  id: string; name: string; kind: "desktop" | "browser" | "server";
  standing: "joining" | "synced" | "refused" | "two_copies" | "restored"; lastSyncAt: string | null; refusal: string | null;
  /** The titles of the notes this device's last bundle got stuck on on this server (backend services/stuckBundle.ts; "" for a note without one), null when nothing is stuck. */
  stuckOn: string[] | null;
  /** Set on the device that asked, when one of the owner's devices asks for the list (services/peerAdmission.ts listMyDevicesForDevice). */
  self?: true;
};
/** What this device still holds that the server does not, counted before its copy may be erased (backend services/peerLetGo.ts). */
export type LetGoLeft = { unsent: number; versions: number; attachments: number; differing: number };
/** The answer of POST /api/peer/hub/let-go (the browser version's "stop keeping a copy here"). `removed`: this device is off the server's list and its copy may
 *  be erased; `ready`: a check without a password found nothing left; `refused`: the exchange stopped with `code` (only picks a sentence). */
export type LetGoState = { state: "ready" } | { state: "removed" } | { state: "left"; left: LetGoLeft } | { state: "refused"; code: string };
/** One row of Settings › My devices (backend services/myDevices.ts; GET /api/me/devices). */
export type MyDeviceRow = {
  /** For the page's own lists only; never shown, and it holds no device id. */
  key: string;
  /** `server`: the server itself. `connected`: a browser or app of this person that the server is talking to now. `joined`: a device that keeps its own copy. */
  role: "server" | "connected" | "joined";
  /** A connected device's short name ("Chrome · Android"; null when not known), a joined device's own name; on the server row its address, null when the
   *  page's own address is the one. */
  name: string | null;
  icon: "server" | "phone" | "computer" | "browser";
  thisDevice: boolean;
  /** Where a joined device stands, and the handle of its buttons; null on the other rows. */
  joined: PeerDevice | null;
};
export type MyDevices = {
  /** `server`: the page talks to the server. `copy`: it talks to one of the owner's devices that keeps its own copy. */
  page: "server" | "copy";
  rows: MyDeviceRow[];
  /** A device can be added from here (the server's page, its owner). */
  addable: boolean;
  /** Why the server's joined devices could not be asked for (a code for lib/serverErrors.ts, never shown); null when they were. */
  problem: string | null;
  /** On the server's page, where the transport is on: whether this person's browser may start keeping its own copy. `owner_only`: only the workspace's owner
   *  may; `members`: someone else is in the workspace, so a copy could not be synced. Absent: not offered. */
  ownCopy?: "ready" | "owner_only" | "members";
};
/** Where the jobs with outside effects run (feeds, outside calendars, push reminders, the task scheduler; backend services/dutyNode.ts dutyState). On a desktop:
 *  `here` (it took them over) or `server`, with how many whole days its server has been out of reach (`serverAwayDays`, null while it is reachable). On a
 *  server: `here`, or `device` with the name of the device that took them over (`deviceName`, the owner's own words) and its handle for 「改回這台伺服器跑」
 *  (`deviceId`, never shown). */
export type PeerDuty =
  | { node: "desktop"; where: "here" | "server"; serverAwayDays: number | null }
  | { node: "server"; where: "here" | "device"; deviceName: string | null; deviceId: string | null };

/** The fields a note row carries on its top level (everything else is an
 *  attribute). The saved-view filter, sort and column rules on the server
 *  (services/filter/sqlClauses.ts) and the collection layouts read the same list. */
const BUILT_IN_FIELD_NAMES = ["title", "slug", "updated_at", "created_at", "sort_order"] as const;
/** The fields a note row carries on its top level, as a set: the one test of "is this field a column of the row or an attribute". */
export const BUILT_IN_FIELDS: ReadonlySet<string> = new Set(BUILT_IN_FIELD_NAMES);

// What a rollup field computes (ROLLUP_OPS) is its own module: only the schema editor, loaded late, needs it in the
// app, and a constant defined here would sit in the boot bundle with this file.
export { ROLLUP_OPS } from "./rollupOps.js";

/** The thicknesses a saved pen preset may hold (the ink toolbar's size ids): the account preference the server keeps
 *  (services/actorPrefs.ts `inkPresets`) and the app's presets (lib/ink/presets.ts). */
export const INK_PRESET_SIZE_IDS = ["fine", "medium", "broad"] as const;

/** The comparisons a saved-view filter may use. The server validates a clause
 *  against these (nodeQuery.ts); the view builder offers them. */
export const FILTER_OP_NAMES = ["eq", "ne", "contains", "empty", "nempty", "gt", "gte", "lt", "lte"] as const;
export type FilterOpName = (typeof FILTER_OP_NAMES)[number];

/** A custom domain as typed: a pasted address loses its scheme and path, and
 *  the host is lower-cased. Settings checks it as typed; the server checks it
 *  again before writing the CNAME file, with the same two functions. */
export function cleanCustomDomain(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
}

/** A bare host name (apex or sub-domain): no scheme, path, port or whitespace. */
export function isCustomDomainHost(host: string): boolean {
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host);
}

/** A key starting with `_` is the system's own (task state, pin, colour, the
 *  published flag, provenance stamps): never listed as a property, never
 *  exported or imported as one, and a client may only write the few the
 *  server names (services/systemAttributes.ts). The one place that says so. */
export function isSystemAttr(key: string): boolean {
  return key.startsWith("_");
}

/** Attributes the editors store for their own content (handwriting strokes,
 *  PDF marks, sketches): drawn on the page, never listed as a field to edit.
 *  They are not `_`-prefixed, so a property list asks for both. */
/** What lies on a note's pages beside the strokes, one attribute each: pictures, placed stickers, text boxes. Whoever carries,
 *  copies, counts or merges a page layer asks these lists, so a new layer is added in one place. */
export const PAGE_PICTURE_ATTRS = ["page_images", "page_stickers"] as const;
export const PAGE_LAYER_ATTRS = ["page_text", ...PAGE_PICTURE_ATTRS] as const;
export const EDITOR_STORAGE_ATTR_KEYS: ReadonlySet<string> = new Set(["ink_data", "page_text", ...PAGE_PICTURE_ATTRS, "board_ink", "note_ink", "note_pages", "pdf_text", "pdf_lines", "pdf_annotations", "pdf_page", "pdf_url", "sketch_data", "slides_data"]);
/** Where a note keeps a drawing page. `ink_data` is the note's own content: a handwriting page, or a PDF's
 *  envelope. `board_ink` is the pen layer of its whiteboard view (the same single-page format, the same codec,
 *  the same merging write): a separate attribute so that drawing on the board never turns the note's content
 *  tab into a handwriting page, and a handwriting page's strokes never show on the board. */
export const INK_DATA_ATTR = "ink_data";
export const BOARD_INK_ATTR = "board_ink";
/** The strokes of a note's 「手寫」 tab (a view of the note, docs/agents/decisions-canvas.md 手寫分頁): the same pages
 *  format as a handwriting note's (`ink_data`) — first page in the document, the rest in `morePages` — but a separate
 *  attribute, so that a note with text can have strokes without its content tab turning into a handwriting page. It is
 *  the note's own data: removing the tab does not touch it. */
export const NOTE_INK_ATTR = "note_ink";
/** Which pages a note has, in order (blank pages and runs of pages of a PDF file): a small JSON list, @onden/markdown/note-pages.
 *  The strokes of those pages stay in `note_ink` under the page's key. Sent with the lean bootstrap (it is a few hundred bytes). */
export const NOTE_PAGES_ATTR = "note_pages";
/** The text of a note's PDF pages for search and the semantic index: `{ [pageKey]: text }`, hidden from the properties panel
 *  and from the Markdown export, never the note's body. Left out of the lean bootstrap (up to ~60,000 characters a note),
 *  so the offline local search does not find PDF text. */
export const PDF_TEXT_ATTR = "pdf_text";
/** The same text WITH where it is on each page, the one format for a PDF's own text layer and for text recognised on a scanned page
 *  (`{ [pageKey]: { source: "pdf" | "ocr", lines: [{ text, box }] } }`, pdfLines.ts). `pdf_text` is derived from it and written with
 *  it. Hidden like `pdf_text`, left out of the lean bootstrap and of the local copy for the same reason. */
export const PDF_LINES_ATTR = "pdf_lines";
/** The attributes that hold the text the app read from a note's PDF pages. Nobody types it, so a person is never asked to choose
 *  between two versions of it. */
export const PDF_TEXT_ATTRS: readonly string[] = [PDF_TEXT_ATTR, PDF_LINES_ATTR];
export const isPdfTextAttr = (key: string): boolean => PDF_TEXT_ATTRS.includes(key);
/** At most this many characters of a PDF's text are kept (`pdf_text` and `pdf_lines` alike): enough for search and the AI to find and
 *  cite a paper, without storing a megabyte of glyphs. */
export const PDF_TEXT_CHAR_LIMIT = 60_000;
/** The layout (= the handwriting module's id) of the stored view that is a note's 「手寫」 tab. */
export const HANDWRITING_LAYOUT = "handwriting";
/** The layout of the stored view that places or hides a note's own 「內容」 tab (a note with no such view shows the built-in tab,
 *  first and always). Holds no data: the text is the note's body whether the tab shows or not. Note-only. */
export const CONTENT_LAYOUT = "content";
/** Layouts the app had and no longer draws (table, board, cards, calendar). A stored view may still name one: it is kept,
 *  carried and accepted on a write exactly as before, and only never shown. This is the one place that tells "was a layout"
 *  from "never was one". */
const RETIRED_VIEW_LAYOUTS: readonly string[] = ["table", "kanban", "calendar", "gallery"];
export const isRetiredViewLayout = (layout: unknown): boolean => typeof layout === "string" && RETIRED_VIEW_LAYOUTS.includes(layout);
/** The retired layouts, for a query that leaves their records out. */
export const retiredViewLayouts = (): string[] => [...RETIRED_VIEW_LAYOUTS];
/** Every attribute that holds drawing data in the ink page format (large, merged on write, content-addressed in
 *  history, left out of the lean bootstrap). */
export const INK_PAGE_ATTRS = [INK_DATA_ATTR, BOARD_INK_ATTR, NOTE_INK_ATTR] as const;
export function isInkPageAttr(key: string): boolean {
  return (INK_PAGE_ATTRS as readonly string[]).includes(key);
}
/** Whether `key` holds strokes: a drawing, or the stickers placed on its pages (`page_stickers`, whose strokes come with them).
 *  Such a value is large and no person or agent reads it as text, so history names it by its hash and a tool is not shown it. */
export const isStrokeDataAttr = (key: string): boolean => isInkPageAttr(key) || key === PAGE_PICTURE_ATTRS[1];
/** Which drawing a History row is about: the note's own handwriting page (`ink_data`) or its whiteboard's pen
 *  layer (`board_ink`) or its 「手寫」 tab (`note_ink`). The history API takes it as `?kind=`; restoring a version writes only that kind's attribute. */
export const INK_KINDS = ["handwriting", "board", "note"] as const;
export type InkKind = typeof INK_KINDS[number];
export const INK_KIND_ATTR: Readonly<Record<InkKind, typeof INK_PAGE_ATTRS[number]>> = { handwriting: INK_DATA_ATTR, board: BOARD_INK_ATTR, note: NOTE_INK_ATTR };
export function isInkKind(value: unknown): value is InkKind {
  return (INK_KINDS as readonly unknown[]).includes(value);
}
// Here, not in inkFormat.ts or inkShapes.ts: a screen that only lists the kinds (the pen defaults read at boot)
// would otherwise load the stored-format code or the shape geometry with it.
/** The kinds the shape button offers, in its order ("circle" is only read). */
export const INK_SHAPE_KINDS: readonly InkShapeKind[] = [
  "line", "arrow", "rectangle", "roundedRectangle", "ellipse", "triangle", "diamond", "star",
];
export function isEditorStorageAttr(key: string): boolean {
  return EDITOR_STORAGE_ATTR_KEYS.has(key);
}

/** The sync protocol: the header a client sends to say which protocol it speaks, and the one every API response
 *  carries to say which the server speaks. Two sides sync only when the numbers are EQUAL: there is no range of
 *  versions that still work together. Different means neither side sends or accepts sync or writes; the changes stay
 *  where they were made, the person is told which side to update, and what waited goes out once the numbers match.
 *  The older side is the one to update: a server refuses an older client (426 `client_too_old`: reload) and a newer
 *  one (426 `server_too_old`: the server needs updating); a client holds back from a server on either side the same way.
 *  Raise CLIENT_PROTOCOL when the shape of what sync carries changes (bootstrap, delta, membership) or a write means
 *  something else than before (3: paragraph identity lives in block_anchors, the text carries no `^id`; 4: a note's
 *  place among its siblings is the key `order_key`, not the integer `sort_order`; 5: a write's response says where it
 *  landed (EVENT_POSITION_HEADER) and every answer that carries rows says where it was read (`head_event_id`): the app
 *  refuses an answer read before a write it was told about, so a server that says neither would leave it unprotected —
 *  the gate makes that explicit instead of silent). A new
 *  optional field, a new route or a bug fix does not need it: raising it locks everyone out until both sides update.
 *  A request with no header (MCP, tokens, health checks, the public site) is not asked. */
export const CLIENT_PROTOCOL_HEADER = "X-Onden-Client-Protocol";
export const SERVER_PROTOCOL_HEADER = "X-Onden-Server-Protocol";
export const CLIENT_PROTOCOL = 5;

/** The requests that carry what sync builds a copy from (bootstrap, delta, bodies, drawings, membership, grants), by
 *  path. Some are POSTs that only read, so "is it a write" is not the question: the server refuses a client
 *  of another protocol on these whatever the method, and a page refuses to send them to a server of another protocol. One list for both. */
export const SYNC_PATH_PREFIXES = ["/api/sync", "/api/bootstrap"] as const;
export function isSyncPath(path: string): boolean {
  const pathname = path.split("?")[0]!;
  return SYNC_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** How the other side's protocol header relates to this build's CLIENT_PROTOCOL: `null` when it is the same. Anything
 *  that is not a whole number counts as "older" (a build that predates the header's meaning). Absent or blank is not
 *  asked here: the caller decides what no header means. */
export function protocolMismatch(headerValue: string): "older" | "newer" | null {
  const version = Number(headerValue);
  if (!Number.isInteger(version) || version < CLIENT_PROTOCOL) return "older";
  return version > CLIENT_PROTOCOL ? "newer" : null;
}

/** Where a write landed in its workspace's order: the id of the last `domain_events` row the write's transaction committed,
 *  a decimal string, on the response to that write (backend eventPositionHeader.ts). Ids are given out and committed under
 *  the workspace's event lock, so for one workspace a larger id is a later commit, and a sync answer whose
 *  `head_event_id` is at least this position was read after the write. A replay of a key already used carries the
 *  original write's position (kept with the key). A refusal and a write that committed no event carry no header (nor
 *  their replays): absent means "no position", never 0. Clients that do not read it lose
 *  nothing (the app's lib/answerPositions.ts is the reader). */
export const EVENT_POSITION_HEADER = "X-Onden-Event-Position";

// The single note read's two headers live in their own module: only the app's lazily loaded read (frontend
// lib/data/serverTruth.ts) reads them, so they stay out of its boot JS.
export { READ_HEAD_HEADER, READ_SERVER_HEADER, EXPECTED_SERVER_HEADER, SERVER_RESTORED_HEADER } from "./readHeaders.js";

// The app page's Content-Security-Policy lives in its own import-free module: the desktop app and Node scripts load that file alone.
export { APP_CSP_MODE, APP_CSP_REPORT_PATH, appCspApplies, appCspHeader, SECURITY_HEADERS, type AppCspMode } from "./appCsp.js";

/** Names the browser or install a write came from: one UUID per device, made once and never synced between devices
 *  or changed by signing in as someone else. The server records it on the write's event (`domain_events.device_id`)
 *  and never sends it back. A missing or malformed value is "no device" (MCP and API tokens have none); never a refusal. */
export const DEVICE_ID_HEADER = "X-Onden-Device-Id";

/** The device's own clock (epoch ms) at the moment a request is SENT, on every request, also one replayed from the offline queue.
 *  A device's clock can be hours off, so the server never compares a device-dated edit time with its own time: it turns the
 *  edit time into an age with this reading (the device's error cancels) and dates the edit on its own logical clock
 *  (backend clientClock.ts). Missing or malformed: no age is known and the edit counts as made when it arrived; never a refusal. */
export const CLIENT_NOW_HEADER = "X-Onden-Client-Now";

/** Most entries one board write (PATCH /api/boards/:id) carries in each of `cards.upsert` and `cards.remove`.
 *  The server's schema refuses more; the app cuts a larger change into requests of at most this many. */
export const BOARD_CARDS_PER_REQUEST_MAX = 5000;
/** The same for `sections.upsert` and `sections.remove`. */
export const BOARD_SECTIONS_PER_REQUEST_MAX = 1000;

/** Whether a note stays off a board it is not on yet because of where the two are: a note in a personal space
 *  (「只有我」) does not go onto a board in another space; it is moved into the board's space first. A tag's board
 *  has no space (`boardSpaceId` null) and takes any note; a note of a shared space may go onto any board. Cards
 *  already on a board are not asked again (moving or resizing one adds no one). One rule for the server, which
 *  refuses the board write (`board_space_mismatch`, packages/backend/src/services/boardWrites.ts), and the app,
 *  which asks before placing (packages/frontend/src/lib/boardCardAudience.ts). */
export function boardCardSpaceRefused(
  note: { readonly spaceId: string | null; readonly spaceKind: string | null },
  boardSpaceId: string | null,
): boolean {
  return boardSpaceId !== null && note.spaceKind === "personal" && note.spaceId !== boardSpaceId;
}

/** The kinds a content node can be (`content_nodes.node_type`). The one place the names are written:
 *  the server's SQL (`spine/nodeSql.ts`) and the app's predicates below build on these, so no
 *  other file spells `'class_tag'` out (guards/nodeKind.guard.test.ts counts the ones left). */
export const NODE_TYPE = { content: "content", tag: "class_tag", canvas: "canvas" } as const;
export const TAG_NODE_TYPE = NODE_TYPE.tag;

/** Whether the row is a tag definition. Tolerates a missing row (`isTag(rows[0])`) so a lookup that may find
 *  nothing needs no `?.`; for a row that must exist, the type still demands `node_type`. */
export function isTag<N extends { readonly node_type?: unknown }>(node: N | null | undefined): node is N & { readonly node_type: typeof NODE_TYPE.tag } {
  return node?.node_type === NODE_TYPE.tag;
}
/** An ordinary note (`content`): not a tag definition, not a canvas. */
export function isNote(node: { readonly node_type?: unknown } | null | undefined): boolean {
  return node?.node_type === NODE_TYPE.content;
}
export function isCanvas(node: { readonly node_type?: unknown } | null | undefined): boolean {
  return node?.node_type === NODE_TYPE.canvas;
}

// A new v4 id where `crypto.randomUUID` is missing (a page over plain http on a LAN address is no secure context): the app's
// page and local-DB worker (frontend lib/uuid.ts) and the browser version's backend worker (backend browser/env.ts) install
// the same fallback. Offered here, not from the root entry, which only gets narrower.
export { randomUUID, installUuidPolyfill } from "./uuid.js";

// JSON that reads the same whatever order its keys came in (jsonb does not keep it): the app compares a view row the
// server gives back with what it sent. Offered here, not from the root entry, which only gets narrower.
export { canonicalJson } from "./canonicalJson.js";

// A rule both sides apply to the same change: where a task's reminder goes when its day or time moves (the server on the
// write, the client on its optimistic copy). Offered here, not from the root entry, which only gets narrower.
export { reminderAfterMove, type ReminderPlacement } from "./taskReminder.js";

// Same-level order keys (migration 200): the one place they are made and compared, shared by the app and the server.
export { longestIncreasing } from "./longestIncreasing.js";
// Which stretches of a long text differ from another, in linear time (the server's line diff past its budget).
export { changedStretches } from "./textPatch.js";
// For arrays too large to spread into a call (a very large note, a whole workspace).
export { appendAll, highest, lowest, spliceAll } from "./appendAll.js";
export { keyBetween, keysBetween, evenOrderKey, evenOrderKeys, isValidOrderKey, orderKeyNeedsRespace, compareOrdered, ORDER_KEY_RESPACE_LENGTH, ORDER_KEY_MAX_LENGTH } from "./orderKey.js";


// ── "Take my notes to another device" through one file (backend routes/stampedSnapshot.ts, frontend lib/deviceFile.ts and browserApp/BringNotes.tsx) ──

/** GET answers the file (lines of JSON, `DEVICE_FILE_NAME`); POST takes the same lines into an EMPTY database. */
export const DEVICE_FILE_PATH = "/api/snapshot";

/** The page is opened to take a file from another device (`?empty=1` on the worker's address): a first open then makes NO sample notes,
 *  because a copy with notes of its own cannot take the file (backend services/stampedJoin.ts). */
export const DEVICE_FILE_EMPTY_PARAM = "empty";

// ── The tag-name shape ──────────────────────────────────────────────────────
// A tag name must be writable as a tag in a note, and what is written as a tag must not be mistaken for anything else.
// A note names a tag three ways: `#name` (letters, digits, `_`, `-` only: text.ts HASHTAG_RE), `{a, b}` at the end of a block
// (blocks.ts: one line, split on `,`, trimmed, an item with `:` is not a tag) and a path `#a/b` or `{a/b}` (split on `/`). The
// `{…}` form is the widest — spaces and any script work there — so the rule is the one of that form:
//   - no `/`, `#`, `,`, `:`, `{`, `}` or control character (newline, tab): they are the grammar's own marks;
//   - none of `; ( ) [ ] = < > " ' \` * | \ $`: the marks of program text. `^[ \t]+ { indent(); ECHO; }` typed as a
//     paragraph ends in braces too, and must stay text (the owner's Lex notes became tags, 2026-11-17);
//   - no space at either end, not empty.
// `研究`, `reading list`, `C++`, `Q&A` and `讀書（小說）` are valid; `#研究` (the marker is not part of the name), `a/b`,
// `C#`, `x, y`, `key:value`, `f(x)` and `it's` are not. For a tag's NAME only a new one is checked (create, rename, undo
// of a rename, pack install: the backend's assertTagNameShape): a tag whose name predates the rule still loads, and can
// be renamed to a valid one.
const TAG_NAME_FORBIDDEN = /[/#,:{};()[\]=<>"'`*|\\$\p{Cc}]/u;

// One exception: the number a name gets when two tags of the same name meet — "idea (2)". Sync and merge give the later
// one that name (tagClashName below is the one place it is formed: stampedMerge/rules/names.ts). The app makes such names itself, so they must be names, and `{idea (2)}` must be that tag. A person may type
// such a name too; the code that numbers a clash takes the next number that is free.
const CLASH_NUMBER = /(?: \(\d+\))+$/;

/** The name the `n`-th tag called `name` is shown under when same-name tags meet (n ≥ 2): "idea (2)". */
export function tagClashName(name: string, n: number): string {
  return `${name} (${n})`;
}

/** Whether `name` can be a tag's name (the rule above). */
export function isTagNameShape(name: string): boolean {
  return name.length > 0 && name.trim() === name && !TAG_NAME_FORBIDDEN.test(name.replace(CLASH_NUMBER, ""));
}

// Where the local edition keeps the notes, said in the person's words. The same edition runs in a web page ("this
// browser") and inside the installed Android app ("this app on this device"); a sentence that says where the notes are
// asks here instead of writing 「瀏覽器」 itself, so it cannot be wrong in the other one.
// The page decides the place (frontend lib/localOnlyStatus.ts `localPlace`) and hands it to the worker as a URL parameter.

export type LocalPlace = "browser" | "app";

/** Query parameter that carries the place to the worker (the worker cannot see the page's native bridge). */
export const BROWSER_APP_PLACE_PARAM = "place";

/** Query parameter: "1" when the page's own mark says this browser has held notes of the person's (the worker cannot read it). */
export const BROWSER_APP_HAD_NOTES_PARAM = "had";

/** IndexedDB databases whose name starts so are the worker's own (saved copies, files, log): it alone erases them. */
export const BROWSER_APP_DB_PREFIX = "onden-browser-";

const PLACE_WORDS: Record<LocalPlace, { zh: string; en: string }> = {
  browser: { zh: "這個瀏覽器", en: "this browser" },
  app: { zh: "這台裝置上的這個 App", en: "this app on this device" },
};

/** "這個瀏覽器" or "這台裝置上的這個 App" (zh), "this browser" or "this app on this device" (en). */
export function localPlaceWords(place: LocalPlace, zh: boolean): string {
  return PLACE_WORDS[place][zh ? "zh" : "en"];
}

/** Reads a `place` parameter back; anything else is the web page. */
export function parseLocalPlace(value: string | null | undefined): LocalPlace {
  return value === "app" ? "app" : "browser";
}


// What a task line's box shows (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲): the status of the
// task it is linked to, not the character written in the note — a note's text is one unit, so two nodes merging it may
// keep an old box while the task (its own unit) holds the newer status. Done is ticked; every other open status is not;
// cancelled leaves the written box (cancelling never moves the box: modules/tasks/lines.ts). Read-time only: never written back.

/** The box a task of `status` shows: true ticked, false not, null the written one (cancelled, or no task). */
export function taskStatusBox(status: string | null | undefined): boolean | null {
  if (!status || status === "cancelled") return null;
  return status === "done";
}

/** `markdown` with each box at `at` (the offset of the character inside `[ ]`, ParsedBlock.checkbox.at) showing `checked`.
 *  Same length as `markdown`: every offset into it stays true. */
export function withTaskBoxes(markdown: string, boxes: ReadonlyArray<{ at: number; checked: boolean }>): string {
  let out = markdown;
  for (const { at, checked } of boxes) {
    const was = out[at];
    if (was !== " " && was !== "x" && was !== "X") continue; // not a box: leave the text as it is
    if ((was !== " ") === checked) continue;
    out = out.slice(0, at) + (checked ? "x" : " ") + out.slice(at + 1);
  }
  return out;
}

/** 直接或間接延伸 `tagId` 的標籤 id（不含自己）。前後端的標籤環檢查與「誰會繼承它」共用這一份。 */
export function tagIdsExtending(tags: readonly { id: string; extendsIds: readonly string[] }[], tagId: string): string[] {
  const children = new Map<string, string[]>();
  for (const tag of tags) {
    for (const parent of tag.extendsIds) children.set(parent, [...(children.get(parent) ?? []), tag.id]);
  }
  const found = new Set<string>();
  for (const queue = [tagId]; queue.length;) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (child !== tagId && !found.has(child)) { found.add(child); queue.push(child); }
    }
  }
  return [...found];
}

// The workspace query spec (docs/architecture/workspace-query.md): what both ends read the same way. It is kept in its own
// file and served from this entry, so the backend takes it through `@onden/markdown/contract` and the root entry stays
// narrow. workspaceQuery.ts imports FILTER_OP_NAMES and isSystemAttr from here and uses them only inside its functions,
// so the two files importing each other is safe at load time.
export {
  parseWorkspaceQuery, queryFromQueryBlock, QUERY_PAGE_MAX, QUERY_OFFSET_MAX, QUERY_BLOCK_PAGE,
  type WorkspaceQuery, type QuerySource, type QueryFilter, type QuerySort, type QueryPage, type QueryProblem,
  type QueryBlockBody, type QueryMatch, QUERY_FILE_SORTS,
} from "./workspaceQuery.js";

// 「拆成幾則」 (noteSplit.ts): the app shows the hint and the server keeps the mark.
/** The size (characters, as String#length counts) from which a note is offered 「拆成幾則」. Typing in the editor
 *  stays smooth well past BLOCK_PARSE_MAX (32k, blocks.ts) since the editor only draws what is on screen, but every save
 *  carries and diffs the whole text and the outline, backlinks and search re-read it; at about 200k characters
 *  (roughly a 300-page book's chapter, ~4,000 lines of notes) a save on a phone starts to be felt. Ten times
 *  smaller than the hard cap (NODE_MARKDOWN_MAX, 2M), which is never a reason to stop writing. */
export const NOTE_SPLIT_SUGGEST_CHARS = 200_000;

/** The note attribute that turns the hint off for that note (on every device: it rides with the note). */
export const SPLIT_HINT_OFF_ATTR = "_split_hint_off";

// ── an AI's answering program ───────────────────────────────────────────────

/** How lately an answering program must have been heard from to count as there. It polls every ~25 s and reports every
 *  few seconds while it works, and the server notes it at most every 10 s, so two minutes is several missed beats. */
const ANSWERER_CONNECTED_WITHIN_MS = 2 * 60_000;

/** Is a program answering for an AI right now? `seenAt` is the server's `answerer_seen_at`: the last time an answering
 *  program polled, claimed or reported (never merely a call made with a connection code). */
export const answererConnected = (seenAt: string | null | undefined, now: number): boolean =>
  now - (seenAt ? Date.parse(seenAt) : NaN) <= ANSWERER_CONNECTED_WITHIN_MS;

type TextQuery = {
  /** Every group must match; a group matches when any of its terms does (`a OR b`). */
  groups: string[][];
  /** None of these may appear. */
  excluded: string[];
};

/** How the text part of a query (parseSearchQuery `text`) is read, by both engines and by the app's own matching: words (AND), "phrases", `a OR b`, `-excluded`; every other character is part of its
 *  word. OR binds tighter than the space between words: `a b OR c` is a AND (b OR c). `or` with no other word is the word itself. */
export function parseTextQuery(text: string): TextQuery {
  const groups: string[][] = [];
  const excluded: string[] = [];
  let joinNext = false;
  const tokens = text.match(/-?"[^"]*"|\S+/g) ?? [];
  if (tokens.length === 1 && tokens[0]!.toUpperCase() === "OR") return { groups: [[tokens[0]!]], excluded };
  for (const token of tokens) {
    if (token.toUpperCase() === "OR") { joinNext = groups.length > 0; continue; }
    const negated = token.startsWith("-") && token.length > 1;
    const term = (negated ? token.slice(1) : token).replace(/^"|"$/g, "").trim();
    if (!term) continue;
    if (negated) { excluded.push(term); joinNext = false; continue; }
    if (joinNext) groups[groups.length - 1]!.push(term);
    else groups.push([term]);
    joinNext = false;
  }
  return { groups, excluded };
}

/** `xml` without the characters XML 1.0 does not allow at all (most C0 controls, a lone surrogate, U+FFFE/U+FFFF).
 *  No escape can carry them, and one in a title makes a strict reader refuse the whole file. */
export function stripXmlForbidden(xml: string): string {
  return xml.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
}
export { escapeRegExp } from "./escapeRegExp.js";
// Here, not the root entry: whether a link the person typed may be handed to another app (the list is in urlSchemes).
export { isAppLink } from "./urlSchemes.js";
/** Whether a text of `length` UTF-16 units may not be written where one of `was` units stood (0: nothing, a new note). A
 *  note can be over a cap already (two devices' words merged, or stored before the cap): it is still written while it does
 *  not get longer, or nobody could edit it down. */
export const grewPastCap = (length: number, was: number, cap: number): boolean => length > cap && length > was;

/** A preference kept per space (`aiAnswerer`, `startElsewhere`) holds at most this many entries. */
export const SPACE_PREF_MAX = 200;
/** The most notes one account keeps hidden from its tree (pref `hiddenFromTree`, frontend lib/hiddenFromTree). */
export const HIDDEN_FROM_TREE_MAX = 1000;
/** 「在外部 App 開始」: the longest id of a way of opening, value of a way (a link of one's own), and project. */
export const START_WAY_MAX = 40;
export const START_VALUE_MAX = 2000;
export const START_PROJECT_MAX = 500;

/** The most of one `{{memory}}` paragraph a list and a prompt carry; longer words are cut there, so a reader that looks
 *  the paragraph up again in the note compares this much of it. */
export const MEMORY_ITEM_CHARS = 600;
