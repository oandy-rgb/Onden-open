// The write-ahead log of the browser app: every write request is recorded here BEFORE the backend runs it, so a
// page that is closed or reloaded right after an edit loses nothing. The database copy (snapshotStore.ts) is
// still how data is kept; the journal covers the gap between two copies (docs/architecture/browser-app.md §4).
//
// Contract:
//   • append() resolves when the entry is durable (an IndexedDB transaction with strict durability). Only then does
//     the worker run the request and answer "saved".
//   • Each copy records `journalSeq` = the last entry that was fully run when the copy was made (saveLoop does this
//     inside the same queue job as the copy, so no entry is half-in). On boot, entries after that number are run
//     again in order; entries up to it are never replayed, which is why replay is safe without relying on every
//     request carrying an idempotency key (the ones that do carry it keep it, so a request is also deduplicated
//     by the backend itself).
//   • A replay runs the request again, so whatever the backend makes up while running it (a new row's id) is made up
//     again. The page was already answered with the first run's id and keeps using it, so a create that lets the caller
//     name the new row gets its id here, before it is logged and run (`withCallerId`): both runs make the same row.
//     A create whose answered id the page goes on using must therefore take it from the caller and be listed below.
//     The rows a request cannot name (paragraph anchors, a split's notes) draw their ids from the entry's `seed` instead.
//   • A request whose body is larger than MAX_BODY_BYTES is not logged (it is covered by the next copy only); the
//     journal says so (`skippedLarge`), and the person is never told such a change is safer than it is.

import { idbCommitted, idbRequest } from "./idb.js";

export const MAX_BODY_BYTES = 16 * 1024 * 1024;

export type JournalEntry = {
  seq: number;
  method: string;
  path: string;
  headers: Array<[string, string]>;
  body: ArrayBuffer | null;
  /** What the ids the request cannot name are drawn from, the same on a replay (services/madeIds.ts). Absent in older entries. */
  seed?: string;
  /** The copy of the notes this change was made to (notesHome.ts). Absent in entries logged before copies had names. */
  copy?: string;
};

/** Whose entries a journal reads and clears: those of one copy of the notes, and of the entries that name none (logged by an
 *  older build) the ones notesHome.ts gives this copy. Those are two sets, because an old entry that may also be the other copy's
 *  is replayed here but must stay until that copy has it too: `replaysUnnamed` are read (and so replayed), `clearsUnnamed` are
 *  forgotten once a save holds them. Entries of another copy are never touched. */
export type JournalOwner = { copy: string; replaysUnnamed?: ReadonlySet<number>; clearsUnnamed?: ReadonlySet<number> };

export type Journal = {
  /** Records a request; resolves with its number once it is durable. Rejects if it could not be recorded. */
  append(request: Omit<JournalEntry, "seq">): Promise<number>;
  /** This copy's entries with a number above `seq`, oldest first. */
  after(seq: number): Promise<JournalEntry[]>;
  /** The highest number ever used (0 when empty). */
  lastSeq(): Promise<number>;
  /** Forget this copy's entries up to and including `seq` (the copy that contains them is durable). */
  trimThrough(seq: number): Promise<void>;
  /** Numbers must stay above the copy that was loaded (a trimmed log starts empty, but that copy remembers its number). */
  startAfter(seq: number): void;
  /** Forget this copy's entries ("start over"). */
  clear(): Promise<void>;
};

/** The log's IndexedDB database: every start of an earlier build made it, so it also says IndexedDB was not cleared since. */
export const JOURNAL_DB = "onden-browser-journal";
const STORE = "entries";

/** Whether a request is something the journal should keep: anything that may change data. */
export function isJournaled(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return false;
  const bare = path.split("?")[0];
  // The worker's own endpoints, signing in/out (the local session is made again on every start), and the steps of a
  // restore (its upload lives only in memory, so a replayed "apply" could not find it; the restore's result is a
  // change to the database like any other and is saved by the copy that follows it). Uploaded files: the file is on the
  // browser's storage before the upload is answered, and a replay would store it a second time under a new id.
  // The sync pulls are POSTs that only read (routes/sync.ts). The join screen's steps (/api/peer/hub/*) are a conversation with the owner's server, not an
  // edit: replayed at the next open they would ask the server for a new pairing, or join, behind the owner's back. What of them must outlive a closed tab is
  // written out before the server is told (services/peerJoin.ts useDurableWrites, browser/peerNode.ts).
  return !bare.startsWith("/api/browser-app/") && bare !== "/api/sync" && !bare.startsWith("/api/sync/") && !bare.startsWith("/api/auth/") && !bare.startsWith("/api/backup/restore") && bare !== "/api/media"
    && !bare.startsWith("/api/peer/hub/");
}

/** The creates whose new row the caller may name in the JSON body (`idKey`) and that otherwise get a random one: a note, a copy of one,
 *  a link, a canvas (routes/nodes.ts, edges.ts, canvases.ts), a view on a note or a tag, a space, the child note a paragraph is made
 *  (routes/nodes.ts, tags.ts, spaces.ts), a task standalone or under a note and a focus record (modules/tasks create.ts,
 *  focus.ts), an article saved as a note (modules/rss/routes.ts, `node_id`), an outside calendar (modules/external_calendars/routes.ts:
 *  the browser app sets no ONDEN_SECRET_KEY, so today it refuses that create before making an id; listed so a replay stays right without
 *  relying on that) and the tag a pack makes (routes/tags.ts POST /import, services/tagPacks.ts installTagPack).
 *  A tag made by name is not here: with no id it gets the same id on every run (tagWrites.ts), and giving it a random one would change that.
 *  Every create that takes the caller's id and otherwise makes a random one is either here or excused with its reason in
 *  test/guards/journalCallerIds.guard.test.ts, which turns red for one that is neither. */
const CREATES_NAMED_BY_CALLER: ReadonlyArray<{ route: RegExp; idKey: string }> = [
  { route: /^\/api\/nodes$/, idKey: "id" }, { route: /^\/api\/nodes\/[^/]+\/duplicate$/, idKey: "id" },
  { route: /^\/api\/edges$/, idKey: "id" }, { route: /^\/api\/canvases$/, idKey: "id" },
  { route: /^\/api\/tasks$/, idKey: "id" }, { route: /^\/api\/nodes\/[^/]+\/tasks$/, idKey: "id" }, { route: /^\/api\/tasks\/focus$/, idKey: "id" },
  { route: /^\/api\/rss\/items\/[^/]+\/save$/, idKey: "node_id" },
  { route: /^\/api\/external-calendars$/, idKey: "id" },
  { route: /^\/api\/nodes\/[^/]+\/views$/, idKey: "id" }, { route: /^\/api\/tags\/[^/]+\/views$/, idKey: "id" },
  { route: /^\/api\/spaces$/, idKey: "id" }, { route: /^\/api\/nodes\/[^/]+\/block-to-child$/, idKey: "child_id" },
  { route: /^\/api\/tags\/import$/, idKey: "id" },
];

/**
 * `request` as it is logged and run: a create from CREATES_NAMED_BY_CALLER whose body names no id gets one, so its replay makes the row
 * under the id the first run answered with. Any other request, and a body that is not a JSON object, is returned as it is.
 *   withCallerId({ method: "POST", path: "/api/nodes", headers, body: '{"title":"a"}' })   // body '{"title":"a","id":"<new uuid>"}'
 */
export function withCallerId<R extends Omit<JournalEntry, "seq">>(request: R): R {
  const path = request.path.split("?")[0];
  const create = request.method.toUpperCase() === "POST" ? CREATES_NAMED_BY_CALLER.find(({ route }) => route.test(path)) : undefined;
  if (!create) return request;
  let body: unknown = {};
  if (request.body && request.body.byteLength > 0) {
    try { body = JSON.parse(new TextDecoder().decode(request.body)); } catch { return request; }
  }
  // A key that is present but is no id (null, "") is left as it came: every create on the list answers it 400 (a zod `.uuid().optional()`,
  // or installTagPack's own check), so neither run makes a row and there is nothing to replay under another id.
  if (typeof body !== "object" || body === null || Array.isArray(body) || create.idKey in body) return request;
  const named = new TextEncoder().encode(JSON.stringify({ ...body, [create.idKey]: crypto.randomUUID() })).buffer as ArrayBuffer;
  // the body was empty: it is JSON now (the length the page sent is not the length of this one)
  const headers = request.headers.filter(([name]) => !/^content-(type|length)$/i.test(name));
  return { ...request, headers: [...headers, ["content-type", "application/json"]], body: named };
}

/** The numbers of the entries that name no copy (logged before copies had names), oldest first; empty without a log. */
export async function unnamedEntries(): Promise<number[]> {
  if (typeof indexedDB === "undefined") return [];
  const open = indexedDB.open(JOURNAL_DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: "seq" }); };
  let db: IDBDatabase;
  try { db = await idbRequest(open); } catch { return []; }
  try {
    return ((await idbRequest(db.transaction(STORE, "readonly").objectStore(STORE).getAll())) as JournalEntry[])
      .filter((entry) => entry.copy === undefined).map((entry) => entry.seq);
  } finally {
    db.close();
  }
}

/** `undefined` when this browser has no IndexedDB (then nothing but the copy protects a change). */
export async function openJournal(owner?: JournalOwner): Promise<Journal | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  const open = indexedDB.open(JOURNAL_DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: "seq" }); };
  let db: IDBDatabase;
  try { db = await idbRequest(open); } catch { return undefined; }
  // Numbers keep growing across starts even when the log was emptied, so a copy's `journalSeq` never points
  // at a different entry than it did when it was made.
  let floor = 0;
  const highest = async (): Promise<number> => {
    const cursor = await idbRequest(db.transaction(STORE, "readonly").objectStore(STORE).openCursor(null, "prev"));
    return Math.max(floor, cursor ? (cursor.value as JournalEntry).seq : 0);
  };
  let next = (await highest()) + 1;
  // `durability: "strict"` (Chromium, Firefox) asks for the entry to reach the disk before oncomplete; Safari ignores it.
  const write = () => db.transaction(STORE, "readwrite", { durability: "strict" } as IDBTransactionOptions);
  const owned = (entry: JournalEntry, unnamed: ReadonlySet<number> | undefined) => !owner || (entry.copy === undefined ? !!unnamed?.has(entry.seq) : entry.copy === owner.copy);
  const mine = (entry: JournalEntry) => owned(entry, owner?.replaysUnnamed);
  /** Delete this copy's entries in `range` (all of the log without one), in one transaction. */
  const forget = async (range?: IDBKeyRange) => {
    const transaction = write();
    const cursor = transaction.objectStore(STORE).openCursor(range);
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      if (owned(at.value as JournalEntry, owner?.clearsUnnamed)) at.delete();
      at.continue();
    };
    await idbCommitted(transaction);
  };
  return {
    async append(request) {
      const seq = next++;
      const transaction = write();
      transaction.objectStore(STORE).put({ ...request, seq, ...(owner ? { copy: owner.copy } : {}) } satisfies JournalEntry);
      await idbCommitted(transaction);
      return seq;
    },
    async after(seq) {
      const range = IDBKeyRange.lowerBound(seq, true);
      return ((await idbRequest(db.transaction(STORE, "readonly").objectStore(STORE).getAll(range))) as JournalEntry[]).filter(mine);
    },
    lastSeq: highest,
    startAfter(seq) { floor = Math.max(floor, seq); next = Math.max(next, floor + 1); },
    async trimThrough(seq) {
      floor = Math.max(floor, seq);
      await forget(IDBKeyRange.upperBound(seq));
    },
    async clear() {
      floor = Math.max(floor, next - 1);
      await forget();
    },
  };
}
