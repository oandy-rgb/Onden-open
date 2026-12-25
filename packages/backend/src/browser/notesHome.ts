// Where this browser's notes live. The one place that knows there is more than one kind of browser storage for them: the
// rest of the worker gets one saved copy, its files and its log, and never chooses (docs/architecture/browser-app.md §4.2).
//
// A browser can give a page OPFS at one start and not at the next (an update, a setting, a full quota). So:
//   • Both places are looked at before anything is chosen. A copy that exists is the home, whatever else is available.
//   • Which copy is in use is remembered in IndexedDB, outside the copies. A remembered copy whose place cannot be looked
//     at now refuses the start ("unreachable-copy"): nothing is made in another place, where it would look like every note
//     was gone and the edits only the log holds would be replayed onto the wrong notes.
//   • Two copies (a browser that moved between the two before this rule): neither is ever thrown away. The one saved later
//     is opened, and the person can switch to the other (useOtherCopy).
//   • Each copy has a name. The log's entries carry it, are replayed only onto that copy, and are forgotten only after a
//     save that holds them (durable). Entries an older build logged carry no name: judgeUnnamed alone says whose they are.
//     Only a copy an older build made takes them (`keepsOldLog`, told by its name). One that may be either of two such copies'
//     is replayed onto each when it is opened, and stays until both have it. A copy this build made ("start over") takes none.
import { bootFailure } from "./schemaCheck.js";
import type { SavedDatabase, CopyMeta, SnapshotStore, SnapshotStoreKind, StoreDirectory } from "./snapshotStore.js";
import { createIndexedDbStore, createOpfsStore, DIR, noSnapshotStore, probeWriting } from "./snapshotStore.js";
import { JOURNAL_DB, openJournal, unnamedEntries, type Journal } from "./journal.js";
import { memoryMediaFiles, openMediaFiles } from "./mediaStorage.js";
import type { MediaFiles } from "../services/mediaFiles.js";
import { TEMP_SESSION_MEDIA_LIMIT_BYTES, type FromWorker } from "@onden/markdown";
import { idbCommitted, idbRequest } from "./idb.js";

type Place = "opfs" | "indexeddb";
/** browserBridge.ts `BrowserOtherCopy`, read off the message so the markdown root entry stays as it was. */
type BrowserOtherCopy = Extract<FromWorker, { t: "boot-failed" }>["otherCopy"];
const otherThan = (place: Place): Place => (place === "opfs" ? "indexeddb" : "opfs");

export type NotesHome = {
  /** The saved copy of this start. */
  store: SnapshotStore;
  /** Its uploaded files. */
  media: { files: MediaFiles; kind: SnapshotStoreKind };
  /** Its log; undefined when nothing is logged (a temporary session, a browser without IndexedDB). */
  journal: Journal | undefined;
  /** Whether this browser holds a second copy that is not the one open, and whether it could be read. */
  otherCopy: BrowserOtherCopy;
  /** Entries an older build logged (no copy named) that this start applied although they may be the notes' in the other place,
   *  which cannot be looked at now. They stay in the log for it. */
  unsureOfCopy: number;
  /** Entries an older build logged that the other copy has not had yet (whether or not this start applied them too): they stay in
   *  the log and are applied to it when it is opened. */
  forOtherCopy: number;
  /** What a save made now says about itself. */
  stamp(journalSeq: number, schema: string): CopyMeta;
  /** A save with this `meta` is durable: the log no longer has to hold what it covers. */
  durable(meta: CopyMeta): Promise<void>;
  /** From the next start on, open the other copy. This one stays as it is. Rejects when that cannot be recorded (nothing changed then). */
  useOtherCopy(): Promise<void>;
  /** Erase this copy, its files and its log ("start over"). The other copy is not touched. */
  startOver(): Promise<void>;
};

export type NotesHomeOptions = {
  /** A temporary session: the browser's storage is neither looked at nor written. */
  temporary?: boolean;
  /** Start as a browser without OPFS would (`?store=indexeddb`, the e2e path). */
  withoutOpfs?: boolean;
  /** The page's own mark says this browser has held notes of the person's (lib/browserAppDataMark.ts in the frontend). */
  hadNotes?: boolean;
};

/** Which copy is in use. `saved`: a save of it has been durable; until then it may exist only as its log. */
type HomeRecord = { place: Place; copy: string; saved: boolean };

const RECORD_DB = "onden-browser-app-home";
const RECORD_STORE = "home";
const RECORD_KEY = "home";

async function openRecord(): Promise<{ read(): Promise<HomeRecord | undefined>; write(record: HomeRecord): Promise<void> }> {
  const nothing = { read: async () => undefined, write: async () => {} };
  if (typeof indexedDB === "undefined") return nothing;
  let db: IDBDatabase;
  try {
    const open = indexedDB.open(RECORD_DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(RECORD_STORE); };
    db = await idbRequest(open);
  } catch {
    return nothing;
  }
  return {
    read: () => idbRequest<HomeRecord | undefined>(db.transaction(RECORD_STORE, "readonly").objectStore(RECORD_STORE).get(RECORD_KEY)),
    async write(record) {
      const transaction = db.transaction(RECORD_STORE, "readwrite", { durability: "strict" } as IDBTransactionOptions);
      transaction.objectStore(RECORD_STORE).put(record, RECORD_KEY);
      await idbCommitted(transaction);
    },
  };
}

/** A place that could be looked at. `saved`: its copy, "damaged" when there is one that cannot be read (it is a copy all the
 *  same: the start says it is damaged), undefined when it holds none. */
type Looked = { saved: SavedDatabase | "damaged" | undefined; store(): Promise<SnapshotStore> };
/** undefined: the place cannot be looked at now, so what it holds is unknown. */
type Sight = Looked | undefined;

async function lookAt(store: SnapshotStore): Promise<Looked> {
  const saved = await store.read().catch(() => "damaged" as const);
  return { saved, store: async () => store };
}

async function lookAtOpfs(): Promise<Sight> {
  if (typeof navigator.storage?.getDirectory !== "function") return undefined;
  try {
    const root = await navigator.storage.getDirectory();
    let directory: StoreDirectory;
    try {
      directory = (await root.getDirectoryHandle(DIR)) as unknown as StoreDirectory;
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== "NotFoundError") throw error;
      return { saved: undefined, store: async () => createOpfsStore() };
    }
    return await lookAt(await createOpfsStore(directory));
  } catch {
    return undefined;
  }
}

async function lookAtIndexedDb(): Promise<Sight> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    return await lookAt(await createIndexedDbStore());
  } catch {
    return undefined;
  }
}

/** The empty store of `place`, proved writable; undefined when notes cannot be put there. */
async function emptyStore(place: Place, sight: Sight): Promise<SnapshotStore | undefined> {
  if (!sight) return undefined;
  try {
    const store = await sight.store();
    if (place === "opfs") await probeWriting((await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true })) as unknown as StoreDirectory);
    return store;
  } catch {
    return undefined;
  }
}

/** Whether IndexedDB still holds what an earlier start put there: it has not been cleared, so a copy kept in it would be seen. */
const keptALog = async (): Promise<boolean> => ((await indexedDB.databases?.().catch(() => [])) ?? []).some((db) => db.name === JOURNAL_DB);

const savedAt = (saved: SavedDatabase | "damaged" | undefined): number => (saved && saved !== "damaged" ? (saved.meta.savedAt ?? 0) : 0);
const nameOf = (saved: SavedDatabase | "damaged" | undefined): string | undefined => (saved && saved !== "damaged" ? saved.meta.copy : undefined);

/** The name of a copy an older build made: the same at every start, whether or not it was saved since. */
const unnamed = (place: Place) => `unnamed-${place}`;
/** Whether an older build's log may belong to the copy of this name (undefined: the copy was saved without one). Told by the
 *  kind of name, not by whether there is one: a save can land half-way through replaying that log, and the rest is still its.
 *  A copy this build makes gets a random name, so nothing an older build logged comes back into it. */
const keepsOldLog = (copy: string | undefined): boolean => copy === undefined || copy === unnamed("opfs") || copy === unnamed("indexeddb");

const unreachable = () => bootFailure("unreachable-copy", "the place that holds the saved copy cannot be opened now");

/** What one place says about an old (unnamed) log entry: it holds no copy that takes them (and so needs none), it cannot be
 *  looked at or read now (it may need any of them), or the `journalSeq` of its copy. */
type PlaceState = "none" | "unknown" | number;

function stateOf(place: Place, sights: Record<Place, Sight>, absent: Record<Place, boolean>): PlaceState {
  const sight = sights[place];
  if (!sight) return absent[place] ? "none" : "unknown";
  if (sight.saved === undefined) return "none";
  if (sight.saved === "damaged") return "unknown";
  return keepsOldLog(sight.saved.meta.copy) ? sight.saved.meta.journalSeq : "none";
}

/** Whether the copy in a place may still need an old entry: one at or below its `journalSeq` it already has, or never needed. */
const mayNeed = (state: PlaceState, seq: number): boolean => state === "unknown" || (typeof state === "number" && seq > state);

/** What the copy opened at `opened` does with the log entries that name no copy (an older build logged them; `entries` are their
 *  numbers, lowest first). An older build replayed every entry above the opened copy's `journalSeq`, trimmed the log through
 *  a save's `journalSeq`, and numbered on from the highest left; a browser that moved between the two places therefore leaves
 *  entries whose copy the numbers do not tell (an edit to one copy replayed onto the other and edited on there, before either
 *  was saved). So any entry above a copy's `journalSeq` may be that copy's:
 *    • it is replayed onto that copy when it is opened, as an older build would have done. Not later: the copy is written on
 *      once it is open, and an old entry run after that would undo what was written since;
 *    • it stays in the log until the other place has it too (saved past it), holds no copy, or is not in this browser (`clears`).
 *  One at or below a copy's `journalSeq` that copy already has, or never needed: it is not replayed there.
 *  `takesOld`: the opened copy is one `keepsOldLog` names; any other takes none. One with nothing saved yet takes them all
 *  unless the other place shows such a copy (then they are that one's).
 *  `absent`: places this browser does not have at all, so they hold nothing although they were not looked at.
 *  Counted for the page: `forOtherCopy`, those the other copy has still to get; `unsureOfCopy`, those replayed here while the
 *  other place cannot be looked at and whose numbers do not follow on this copy's save (they may be the other place's). */
function judgeUnnamed(entries: readonly number[], opened: Place, takesOld: boolean, sights: Record<Place, Sight>, absent: Record<Place, boolean>):
  { replays: Set<number>; clears: Set<number>; unsureOfCopy: number; forOtherCopy: number } {
  const here = stateOf(opened, sights, absent);
  const there = stateOf(otherThan(opened), sights, absent);
  const otherUnseen = !sights[otherThan(opened)] && !absent[otherThan(opened)];
  const runStart = new Map<number, number>();
  entries.forEach((seq, i) => runStart.set(seq, i > 0 && entries[i - 1] === seq - 1 ? runStart.get(seq - 1)! : seq));
  const replays = new Set<number>();
  const clears = new Set<number>();
  let unsureOfCopy = 0;
  let forOtherCopy = 0;
  for (const seq of entries) {
    const takes = takesOld && (here === "none" ? there === "none" || otherUnseen : mayNeed(here, seq) && here !== "unknown");
    if (takes) replays.add(seq);
    // a save of this copy that reaches `seq` leaves it needed by no one here: it holds it, or does not need it
    if ((takes || !mayNeed(here, seq)) && !mayNeed(there, seq)) clears.add(seq);
    if (takes && otherUnseen && typeof here === "number" && runStart.get(seq)! - 1 > here) unsureOfCopy++;
    if (typeof there === "number" && seq > there) forOtherCopy++;
  }
  return { replays, clears, unsureOfCopy, forOtherCopy };
}

/** Look at both places and settle on one. Rejects with "unreachable-copy" when the notes are in a place this start cannot
 *  open: nothing has been written then. */
export async function openNotesHome(options: NotesHomeOptions = {}): Promise<NotesHome> {
  if (options.temporary) return unkept(memoryMediaFiles(TEMP_SESSION_MEDIA_LIMIT_BYTES));

  const record = await openRecord();
  const remembered = await record.read().catch(() => undefined);
  const sights: Record<Place, Sight> = { opfs: options.withoutOpfs ? undefined : await lookAtOpfs(), indexeddb: await lookAtIndexedDb() };
  const holds = (place: Place) => sights[place]?.saved !== undefined;

  let chosen: { place: Place; store: SnapshotStore } | undefined;
  const take = async (place: Place) => { chosen = { place, store: await sights[place]!.store() }; };
  /** Keep the name the remembered copy had: it was never saved, and its log carries that name. */
  let unsaved: string | undefined;

  if (remembered && holds(remembered.place)) {
    await take(remembered.place);
  } else if (remembered) {
    const sight = sights[remembered.place];
    // Never saved: all there is of it is its log, which only that copy may get.
    const logged = !remembered.saved && ((await (await openJournal({ copy: remembered.copy }))?.after(0))?.length ?? 0) > 0;
    if (!sight && (remembered.saved || logged)) throw unreachable();
    if (sight && !remembered.saved) {
      const store = await emptyStore(remembered.place, sight);
      if (!store && logged) throw unreachable();
      if (store) { chosen = { place: remembered.place, store }; unsaved = remembered.copy; }
    }
    // else: that place was looked at and holds nothing (cleared by the browser or the person): choose again
  }
  if (!chosen) {
    const copies = (["opfs", "indexeddb"] as const).filter(holds);
    if (copies.length) {
      // The later save wins; two copies from before saves were dated: OPFS, which is what earlier builds opened.
      await take(copies.reduce((best, place) => (savedAt(sights[place]!.saved) > savedAt(sights[best]!.saved) ? place : best)));
    } else {
      // Nothing to be seen, in a browser that has held notes (before there was a record). They are in the place that cannot be
      // looked at, unless both were cleared: then the start goes on and the page says the notes are gone. An IndexedDB that
      // still has an earlier start's log was not cleared, so they are in the unseen OPFS.
      if (options.hadNotes && (!sights.indexeddb || (!sights.opfs && await keptALog()))) throw unreachable();
      for (const place of ["opfs", "indexeddb"] as const) {
        const store = await emptyStore(place, sights[place]);
        if (store) { chosen = { place, store }; break; }
      }
    }
  }
  // Neither place takes notes (a private window): nothing is kept, and the page says so.
  if (!chosen) return unkept((await openMediaFiles("none")).files);

  const { place, store } = chosen;
  const other = otherThan(place);
  const saved = sights[place]!.saved;
  const oldEntries = await unnamedEntries().catch((): number[] => []);
  // Nothing saved here: the copy is an older build's if this is the first start to see its log (no record yet), or the record's
  // unsaved copy was (its place could not be used since). Otherwise it is made now.
  const fromOldBuild = remembered ? !remembered.saved && keepsOldLog(remembered.copy) : oldEntries.length > 0;
  const copy = unsaved ?? nameOf(saved)
    ?? (saved === undefined ? (fromOldBuild ? unnamed(place) : crypto.randomUUID()) : saved === "damaged" && remembered?.place === place ? remembered.copy : unnamed(place));
  const unnamedVerdict = judgeUnnamed(oldEntries, place, keepsOldLog(copy), sights, { opfs: !!options.withoutOpfs || typeof navigator.storage?.getDirectory !== "function", indexeddb: false });
  let kept = saved !== undefined;
  // Before the first entry can be logged under this name.
  const remember = () => record.write({ place, copy, saved: kept }).catch(() => {});
  await remember();
  const media = await openMediaFiles(place);
  const journal = await openJournal({ copy, replaysUnnamed: unnamedVerdict.replays, clearsUnnamed: unnamedVerdict.clears }).catch(() => undefined);
  const otherCopy: BrowserOtherCopy = !holds(other) ? "none" : sights[other]!.saved === "damaged" ? "damaged" : "readable";

  return {
    store,
    media,
    journal,
    otherCopy,
    unsureOfCopy: unnamedVerdict.unsureOfCopy,
    forOtherCopy: unnamedVerdict.forOtherCopy,
    stamp: (journalSeq, schema) => ({ journalSeq, schema, copy, savedAt: Date.now() }),
    async durable(meta) {
      // The record first: a log that is emptied must belong to a copy that is known to exist.
      if (!kept) { kept = true; await remember(); }
      await journal?.trimThrough(meta.journalSeq);
    },
    async useOtherCopy() {
      if (otherCopy === "none") return;
      await record.write({ place: other, copy: nameOf(sights[other]!.saved) ?? unnamed(other), saved: true });
    },
    async startOver() {
      await store.clear();
      await journal?.clear().catch(() => {});
      await media.files.clear().catch(() => {});
      // The next start begins afresh here, not on the other copy.
      await record.write({ place, copy: crypto.randomUUID(), saved: false }).catch(() => {});
    },
  };
}

/** A home that keeps nothing. */
function unkept(files: MediaFiles): NotesHome {
  return {
    store: noSnapshotStore(),
    media: { files, kind: "none" },
    journal: undefined,
    otherCopy: "none",
    unsureOfCopy: 0,
    forOtherCopy: 0,
    stamp: (journalSeq, schema) => ({ journalSeq, schema }),
    durable: async () => {},
    useOtherCopy: async () => {},
    startOver: async () => { await files.clear().catch(() => {}); },
  };
}
