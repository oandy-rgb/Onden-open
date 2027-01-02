import { registerModuleState } from "../moduleState";
import { PREFS, getPref, prefsAvailable, removePref, setPref } from "../prefs";
import type { OfflineQueueFailedDetail, WriteMethod } from "./writeQueue";
import { onPageHide, warnBeforeLeaving } from "../pageHide";
import { onAppResume } from "../appResume";
import { randomUUID } from "../uuid";
import { t } from "../i18n";
import { untitledTitle } from "../noteLabel";
import { getRejectedWrites, rejectPendingWrite, storeRejectedWrite, dismissRejectedWrite, keepSentText, readNoteAgain, type RejectedWrite, type PendingWrite } from "../localDb";
import { WriteStorageError, markRecoveryEntryShown } from "./writeErrors";
import { targetIds, targetsEntity, type WriteTarget } from "../pendingWriteTargets";
import { carriedBy, type Fate, type Words } from "./cardFate";
import { hostCan } from "../hostCapabilities";
import { parseFields, routeOf } from "./patchedBody";
import { rememberAnsweredBodyVersion, withBaseVersion } from "./bodyVersions";
import { handedAt, handOf, inSaveOrder, saveStampOf, seenSaves, type SaveRecord } from "../saveOrder";

const pendingExitProtection = new Set<OfflineQueueFailedDetail>();
let offPageHide: (() => void) | null = null;

/** Protect a started write even while it is waiting for its mirror/resource
 * lane. Only page exit exposes it as unconfirmed recovery; ordinary in-flight
 * writes do not flash the recovery panel. The original key is kept for replay. */
export function protectPendingWriteOnExit(request: OfflineQueueFailedDetail): () => void {
  const snapshot = { ...request };
  pendingExitProtection.add(snapshot);
  if (pendingExitProtection.size === 1 && typeof window !== "undefined") {
    offPageHide = onPageHide(preservePendingOnExit);
  }
  return () => {
    pendingExitProtection.delete(snapshot);
    if (pendingExitProtection.size === 0 && typeof window !== "undefined") {
      offPageHide?.();
      offPageHide = null;
    }
  };
}

function preservePendingOnExit(): void {
  for (const request of pendingExitProtection) rememberUnconfirmedWrite(request);
}

/** One value per page load. pagehide of the old page runs AFTER the new page's time origin, so "older than this page"
 *  cannot be told by the clock: an entry says which page life made it instead. */
const PAGE_LIFE = randomUUID();

/** This page load's id (an entry's `life`). */
export function thisPageLife(): string { return PAGE_LIFE; }

/** Whether this page load made the entry (its write may still be on the wire) rather than an earlier one. */
export function madeByThisPage(write: LostWrite): boolean { return write.life === PAGE_LIFE; }

/** True from this page's pagehide (or hidden) until it is shown again. An entry made then is what a LATER page load may
 *  take over (`adoptable`); one made while the page is alive is on its way from a page that may still be open (another
 *  tab, or this one), and nobody else may send it. */
let leaving = false;
if (typeof window !== "undefined" && typeof document !== "undefined") {
  onPageHide(() => { leaving = true; });
  onAppResume(() => { leaving = false; }, ["visible"]);
}

/** Whether a later page load may send the entry itself: it was made on the way out of a page, or by a build that did
 *  not say (then it was made on the way out too). An entry kept while its page was alive (a crash, another open tab's
 *  write, a queue that could not take it) stays in recovery for the person's own retry. */
export function adoptable(write: LostWrite): boolean {
  return !madeByThisPage(write) && (write.life === undefined || write.exited === true);
}

export type LostWrite = {
  id: string;
  /** The page load that made the entry (PAGE_LIFE); absent on entries kept by an older build. */
  life?: string;
  /** Made while that page was going away (see `leaving`). */
  exited?: boolean;
  method: WriteMethod;
  path: string;
  body: string | null;
  idemKey?: string | null;
  /** When the save was handed over (lib/saveOrder.ts); absent on entries kept by an older build. */
  handed_at?: number;
  /** The place in the queue of the refused row it stands for: kept only when that row says no hand-over (keepRefusedBase). */
  made_at?: number | null;
  /** Human-readable preview pulled out of the body (title/markdown), for the UI. */
  text: string;
  at: number;
  /** A server refusal; never eligible for automatic replay. */
  rejection?: string;
  /** Recovery persistence has not been confirmed. Copy before leaving. */
  unpersisted?: boolean;
  /** A refused save that carries no words (a note or a value cleared): never listed, kept only so that nothing built on
   *  it goes with it as base (keepRefusedBase). */
  wordless?: boolean;
  /** What the request acts on, as recorded with the durable row (absent on an
   *  in-memory copy or an older row: read through writeTargets()). */
  targets?: WriteTarget[];
  /** The note text the request carries (a note save), read from `body` once when the
   *  entry is made, so the reload gate compares fields and never parses a body. */
  noteText?: { markdown: string; title?: string };
};

function noteTextOf(body: string | null): LostWrite["noteText"] {
  if (!body) return undefined;
  try {
    const fields: unknown = JSON.parse(body);
    if (!fields || typeof fields !== "object") return undefined;
    const { markdown, title } = fields as { markdown?: unknown; title?: unknown };
    if (typeof markdown !== "string") return undefined;
    return typeof title === "string" ? { markdown, title } : { markdown };
  } catch { return undefined; }
}

// The text the user typed and could lose, pulled out of an opaque write body:
// note title/body, a tag name, a cell value. Anything else in a JSON body
// (ids, types, timestamps) is never shown or copied; a body with none of these
// fields has nothing of the user's in it ("" = no recovery entry).
function previewOf(body: string | null): string {
  if (!body) return "";
  let parsed: unknown;
  try { parsed = JSON.parse(body); }
  catch { return body.trim(); } // not JSON: plain text the user wrote
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const fields = parsed as Record<string, unknown>;
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0 ? v : null;
  const parts = [fields.markdown, fields.body, fields.content, fields.value]
    .map(text).filter((v): v is string => v !== null);
  const title = text(fields.title)?.trim() ?? text(fields.name)?.trim() ?? "";
  if (title && !parts.some(part => part.trimStart().split(/\r?\n/, 1)[0].trim() === title)) {
    parts.unshift(title);
  }
  // Bodies may expose the same text under more than one transport field.
  return [...new Set(parts.map(part => part.trim()))].join("\n").trim();
}

/** Whether a write carries anything the user typed. Id-only writes (duplicate,
 *  move, delete, reorder) have nothing to recover: one plain message is enough. */
function hasUserText(body: string | null): boolean {
  return previewOf(body) !== "";
}

/** Whether a refused write goes to recovery: it holds something typed, or the server cannot store what it holds
 *  (`unstorable_text`), which may sit in a field the panel does not show: that row is never just removed. */
export function keepsRefusal(refusal: unknown, body: string | null): boolean {
  return (body !== null && (refusal as { code?: unknown } | null)?.code === "unstorable_text") || hasUserText(body);
}

// Refusals of the same request on the same target are one problem (a field or cell: the latest value replaces
// the older; a note: when the newer one still holds everything the older
// one did (typing on after a refusal makes a longer copy of the same text)). A create (POST) is a separate intent per
// typed text. When the older one holds a line the newer lacks (the page was reloaded and the same refusal came again
// with less text), hiding it behind the newer entry would lose that text from the panel: it stays its own entry.
const NOTE_SAVE_PATH = /^\/api\/nodes\/[^/]+$/;
function textLines(body: string | null): Set<string> {
  return new Set(previewOf(body).split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
}

// Each item of a snapshot value (stroke, shape, text box, picture, PDF record: an object with an `id`, wherever it nests) as
// its own content, and each container that holds items (a page, the drawing itself with its `erased` table) as the rest of it
// by its path; a holder is read without the items it holds, so adding a stroke to a page does not change the page.
function itemsOf(node: unknown, items: Map<string, string>, path: string): boolean {
  if (Array.isArray(node)) return node.map((child, i) => itemsOf(child, items, `${path}/${i}`)).includes(true);
  if (!node || typeof node !== "object") return false;
  const own: Record<string, unknown> = {};
  let holdsItems = false;
  for (const [key, child] of Object.entries(node)) {
    const nested = child && typeof child === "object" && itemsOf(child, items, `${path}/${key}`);
    holdsItems ||= !!nested;
    if (!nested) own[key] = child;
  }
  const id = (node as { id?: unknown }).id;
  if (typeof id === "string") items.set(id, JSON.stringify(own));
  else if (holdsItems) items.set(`\0${path}`, JSON.stringify(own));
  return holdsItems || typeof id === "string";
}

function snapshotItems(body: string | null): Map<string, string> | null {
  const value = parseFields(body)?.value;
  if (typeof value !== "string") return null;
  try { const items = new Map<string, string>(); itemsOf(JSON.parse(value), items, ""); return items; } catch { return null; }
}

// The newer snapshot holds every item of the older one as the older one had it: an item changed since (a text box edited, a
// stroke moved or erased a little further) is the only copy of its older state, so that older copy stays its own entry.
function snapshotCovers(newer: string | null, older: string | null): boolean {
  if (newer === older) return true;
  const kept = snapshotItems(newer);
  const held = snapshotItems(older);
  // A value this build cannot read item by item is only the same copy when it is identical.
  return !!kept && !!held && [...held].every(([id, content]) => kept.get(id) === content);
}

function newerCoversOlder(newer: RejectedWrite, older: RejectedWrite): boolean {
  if (newer.method !== older.method || newer.path !== older.path || newer.rejection !== older.rejection) return false;
  // A tick moved to recovery after a rename has no title. Removing its card must not discard the rename.
  if (targetIds(newer, "task").length) return previewOf(newer.body) === previewOf(older.body);
  if (newer.method === "POST") return previewOf(newer.body) === previewOf(older.body);
  // A drawing or page layer is a whole snapshot that grows as the user keeps working, so a later
  // refusal of it replaces an older one only when it still holds every stroke, text box and picture
  // the older one did. A later copy that omits one the first still holds is its own entry:
  // dismissing one must not also dismiss the other.
  if (routeOf(newer.method, newer.path)?.value === "value") return snapshotCovers(newer.body, older.body);
  // An ordinary field or cell is replaced by its latest value.
  if (!NOTE_SAVE_PATH.test(newer.path)) return true;
  const kept = textLines(newer.body);
  return [...textLines(older.body)].every((line) => kept.has(line));
}

/** `{ noteText }` for a body that carries a note save, else nothing. */
function noteTextField(body: string | null): Pick<LostWrite, "noteText"> {
  const noteText = noteTextOf(body);
  return noteText ? { noteText } : {};
}

function parseStored(raw: string | null): LostWrite[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    // Entries stored before noteText existed get it from their body.
    return Array.isArray(parsed) ? seenSaves(parsed as LostWrite[]).map((write) => write.noteText ? write : { ...write, ...noteTextField(write.body) }) : [];
  } catch { return []; }
}

let cached: LostWrite[] = [];
let cachedRaw: string | null | undefined;
const listeners = new Set<() => void>();

function getUnconfirmedWrites(): LostWrite[] {
  // Keep the memory copy when browser storage is unavailable (or the page is
  // not yet bound to an account).
  if (!prefsAvailable(PREFS.lostWrites)) return cached;
  const raw = getPref(PREFS.lostWrites);
  if (cachedRaw === undefined && cached.length) {
    // Writes kept in memory before storage was reachable (e.g. before the
    // page was bound to an account) join the stored ones instead of being
    // replaced by them.
    const stored = parseStored(raw);
    const merged = [...stored, ...cached.filter((write) => !write.idemKey || !stored.some((s) => s.idemKey === write.idemKey))];
    const next = JSON.stringify(merged);
    cached = merged;
    cachedRaw = setPref(PREFS.lostWrites, next) ? next : raw;
    return cached;
  }
  if (raw !== cachedRaw) { cachedRaw = raw; cached = parseStored(raw); }
  return cached;
}

let rejectedRows: RejectedWrite[] = [];
let rejectedEntries: LostWrite[] = [];
let snapshot: LostWrite[] = [];
let snapshotUnconfirmed: LostWrite[] | undefined;
let snapshotRejected: LostWrite[] | undefined;

/** Stable external-store snapshot. Durable refusals live in SQLite; a direct
 * refusal keeps a best-effort exit copy until that persistence is confirmed. */
export function getRecoveryWrites(): LostWrite[] {
  const unconfirmed = getUnconfirmedWrites();
  if (snapshotUnconfirmed !== unconfirmed || snapshotRejected !== rejectedEntries) {
    snapshotUnconfirmed = unconfirmed; snapshotRejected = rejectedEntries;
    snapshot = inSaveOrder([...unconfirmed.filter((write) => !write.wordless), ...rejectedEntries]);
  }
  return snapshot;
}

/** Whether this recovery entry is still there after a page reload: a refused
 *  write kept in the local copy, or an entry browser storage really holds
 *  (the memory-only copy of a failed storage write does not count). */
function survivesReload(write: LostWrite): boolean {
  if (!write.unpersisted && write.id.startsWith("rejected:")) return true;
  if (!prefsAvailable(PREFS.lostWrites)) return false;
  return parseStored(getPref(PREFS.lostWrites)).some((stored) => stored.id === write.id);
}

/** The recovery entry that holds exactly this note text (a refused or
 *  unconfirmed save of it) and will still be there after a reload; null when
 *  the text lives only in memory. `title` is checked only when the request
 *  carried one: a body save leaves an unchanged title out. */
export function recoveryHolding(nodeId: string, text: { markdown: string; title?: string }): LostWrite | null {
  for (const write of getRecoveryWrites()) {
    if (!targetsEntity(write, "node", nodeId) || !survivesReload(write)) continue;
    const held = write.noteText;
    if (!held || held.markdown !== text.markdown) continue;
    if (held.title !== undefined && text.title !== undefined && held.title !== text.title) continue;
    return write;
  }
  return null;
}

// Entry id -> every stored row it stands for (the newest save first).
let rejectedGroups = new Map<string, RejectedWrite[]>();

/** Stored rows in the order their saves were handed over; rows of an older build carry no time and go by their number. */
const rowsInSaveOrder = (rows: readonly RejectedWrite[]) => inSaveOrder([...rows].sort((a, b) => a.id - b.id));

function receiveRejected(rows: RejectedWrite[]): void {
  rejectedRows = rows;
  const groups: RejectedWrite[][] = [];
  for (const row of rowsInSaveOrder(rows).reverse()) {
    const group = groups.find(g => newerCoversOlder(g[0], row));
    if (group) group.push(row); else groups.push([row]);
  }
  rejectedGroups = new Map();
  rejectedEntries = groups.reverse().map(([row, ...older]) => {
    const id = `rejected:${row.id}`;
    rejectedGroups.set(id, [row, ...older]);
    return {
      id, method: row.method as WriteMethod, path: row.path,
      body: row.body, idemKey: row.idem_key, text: previewOf(row.body), at: 0, rejection: row.rejection,
      ...(handOf(row) === undefined ? {} : { handed_at: handOf(row) }),
      ...(row.targets ? { targets: row.targets } : {}),
      ...noteTextField(row.body),
    };
  });
  for (const listener of listeners) listener();
}

export async function refreshRecoveryWrites(): Promise<void> {
  try { receiveRejected(await getRejectedWrites()); }
  catch (cause) { throw new WriteStorageError(cause); }
}

let queuedToRecovery = 0;

/** Changes after a queued write has left the queue for recovery, not accepted: the server refused it, or the person
 * moved it there as stuck. A draft waiting on the queue reads it (draftActions.ts queuedDraftOutcome): an empty queue
 * alone never means saved. Counted here, so no caller has to. Process-local. */
export function getQueuedToRecoveryRevision(): number { return queuedToRecovery; }

/** Called for a queued write that will not be sent: after a terminal replay refusal, before any later request is sent,
 * or when a stuck write is moved to recovery.
 * Failing to store the refusal leaves the queue row pending and stops the drain (thrown `WriteStorageError`). Once it
 * is stored, removing older copies of the same request is cleanup only (keepOnlyNewest): it never throws. */
export async function preserveRejectedWrite(write: PendingWrite, reason: string): Promise<void> {
  let row: RejectedWrite;
  try { row = await rejectPendingWrite(write, reason); }
  catch (cause) { throw new WriteStorageError(cause); }
  carried.delete(`rejected:${row.id}`); // a row id can come back after its row was removed
  await keepOnlyNewest(row);
  queuedToRecovery++;
}

/** The refusals kept so far plus `row`, without the other copies of exactly its request (method, path, body): the same
 *  text refused again (after a reload, or for another reason: the note was gone, now its title is too long) is one
 *  entry, under the newest reason. A copy with another refused save of that thing made between the two stays: that one
 *  may have been typed on its text, and the order of saves is how a base is followed back (withoutRefusedBase). The newest copy is already stored, so a failed removal leaves a duplicate (the same
 *  text, the older reason), never a loss: it is logged, not thrown, so the caller does not report the stored text as
 *  unsaved, and a queue drain goes on to the writes behind it. */
async function keepOnlyNewest(row: RejectedWrite): Promise<void> {
  const same = rowsInSaveOrder([...rejectedRows.filter((kept) => kept.id !== row.id && kept.method === row.method && kept.path === row.path), row]);
  const at = same.indexOf(row);
  const copies = same.filter((kept, i) => kept !== row && kept.body === row.body
    && same.slice(Math.min(i, at), Math.max(i, at)).every((other) => other.body === row.body));
  const gone = new Set<number>();
  for (const kept of copies) {
    try { await dismissRejectedWrite(kept); gone.add(kept.id); }
    catch (cause) { console.warn("[onden] an older copy of a refused change could not be removed; both stay in recovery", cause); }
  }
  receiveRejected([...rejectedRows.filter((kept) => kept.id !== row.id && !gone.has(kept.id)), row]);
}

// Set up once, the first time browser storage will not take a refused copy; it asks only while one is still nowhere on
// this device (it can outlive that: the row is stored later, or the person discards the copy).
let warningUnkept = false;
function warnWhileUnkept(): void {
  if (warningUnkept) return;
  warningUnkept = true;
  warnBeforeLeaving(() => getRecoveryWrites().some((write) => write.unpersisted && !survivesReload(write)));
}

/** A direct refusal has no queued row. Preserve it outside replay, including
 * while the worker commit is pending. Storage failure leaves a clearly marked
 * best-effort copy and must not change the original server refusal into success. While neither this browser's storage
 * nor the local database holds it (a text too large for that storage, a full or blocked one), leaving the page asks first.
 * A page with no copy of its own (lib/hostCapabilities.ts "deviceSync": the backend in this browser refused it) keeps it
 * in this browser's storage only — the entry below IS the durable copy there, and it is unmarked once that storage took it.
 * When that storage cannot take it, the entry stays marked and the failure is thrown, as for the copy elsewhere. */
export async function preserveDirectRejection(request: OfflineQueueFailedDetail & { idemKey: string }, reason: string, refusal?: unknown): Promise<void> {
  // Nothing the user typed (duplicate, move, delete…): the caller's one error
  // message is the whole outcome, and nothing is left to recover.
  if (!keepsRefusal(refusal, request.body)) { keepRefusedBase(request, reason); return; }
  const current = getUnconfirmedWrites();
  const existing = current.find(write => write.idemKey === request.idemKey);
  const entry: LostWrite = {
    method: request.method, path: request.path, body: request.body, idemKey: request.idemKey,
    id: existing?.id ?? randomUUID(), text: previewOf(request.body), at: Date.now(),
    handed_at: existing ? existing.handed_at : handedAt(request.idemKey),
    rejection: reason, unpersisted: true, ...noteTextField(request.body),
  };
  const withEntry = (kept: LostWrite) => existing ? current.map(write => write.id === existing.id ? kept : write) : [...current, kept];
  if (!persist(withEntry(entry))) warnWhileUnkept();
  // The entry is on screen from here on (even if durable storage then fails).
  markRecoveryEntryShown(refusal);
  if (hostCan("deviceSync")) {
    const { unpersisted: _marked, ...kept } = entry;
    if (!persist(withEntry(kept))) {
      persist(withEntry(entry));
      throw new WriteStorageError(new Error("this browser's storage did not take the refused change"));
    }
    return;
  }
  // The same text is already kept under this reason (the page was reloaded and the same save was refused again):
  // nothing to store. Under another reason, the new copy replaces it (keepOnlyNewest).
  if (rejectedRows.some((row) => row.method === request.method && row.path === request.path && row.body === request.body && row.rejection === reason)) {
    confirmRecoveredWrite(request.idemKey);
    return;
  }
  let row: RejectedWrite;
  try { row = await storeRejectedWrite({ method: request.method, path: request.path, body: request.body, idem_key: request.idemKey, handed_at: entry.handed_at }, reason); }
  catch (cause) { throw new WriteStorageError(cause); }
  confirmRecoveredWrite(request.idemKey);
  await keepOnlyNewest(row);
}

/** Words typed for a note that does not have them (lib/typingHold): a recovery copy of their own, as its title. Stored
 *  in browser storage before this returns (the page may be on its way out). A refused create's own copy, when it holds
 *  only the app's placeholder title, is replaced by this one. `drop` removes this copy. */
export function keepNewNoteWords(words: string, why: "refused" | "left"): { saved: Promise<void>; drop(): Promise<void> } {
  const body = JSON.stringify({ title: words });
  const empty = why === "refused" ? getRecoveryWrites().find((write) => write.method === "POST" && write.path === "/api/nodes"
    && write.rejection !== undefined && write.text === untitledTitle()) : undefined;
  const reason = empty?.rejection ?? (why === "refused" ? t("This change was rejected") : t("Typed before the new note opened"));
  const saved = preserveDirectRejection({ method: "POST", path: "/api/nodes", body, idemKey: randomUUID() }, reason)
    .then(() => (empty ? removeRecoveryWrite(empty.id) : undefined));
  return {
    saved,
    async drop() {
      await saved.catch(() => {}); // reported by the caller
      const mine = getRecoveryWrites().find((write) => write.path === "/api/nodes" && write.body === body && write.rejection === reason);
      if (mine) await removeRecoveryWrite(mine.id);
    },
  };
}

/** How many refusals without words are kept (keepRefusedBase). */
const WORDLESS_KEPT = 50;

/** A refused save with nothing to recover (the whole note cleared, a value blanked) still replaced a text the server
 *  never took: kept unlisted, under its key, so a save typed on it goes with the text before it (withoutRefusedBase).
 *  Gone once the server takes a later save of the same thing (dropRefusedBases). */
export function keepRefusedBase(request: SaveRecord & { method: string; path: string; body: string | null; idemKey?: string | null; idem_key?: string | null; made_at?: number | null }, reason: string): void {
  const merged = MERGED_SAVES[request.method], fields = merged ? parseFields(request.body) : null;
  if (!merged || !fields || typeof fields[merged.base] !== "string" || typeof fields[merged.value] !== "string" || fields[merged.base] === fields[merged.value]) return;
  const idemKey = request.idemKey ?? request.idem_key;
  const others = getUnconfirmedWrites().filter((write) => !idemKey || write.idemKey !== idemKey);
  // Bounded: a note deleted afterwards never takes a later save, which is what removes them.
  const oldest = new Set(others.filter((write) => write.wordless).slice(0, 1 - WORDLESS_KEPT));
  persist([...others.filter((write) => !oldest.has(write)), {
    method: request.method as WriteMethod, path: request.path, body: request.body, idemKey, id: randomUUID(), text: "", at: Date.now(),
    // A stored row (`idem_key`) with no hand-over was queued by an older build: stamped now, it would read as handed over
    // after everything typed on it. It keeps its place in the queue instead.
    ...("idem_key" in request && handOf(request) === undefined ? { made_at: request.made_at } : { handed_at: handOf(request) ?? handedAt(idemKey) }),
    rejection: reason, wordless: true,
  }]);
}

/** The server took a save: the unlisted refusals handed over before it lead nowhere any more. */
function dropRefusedBases(request: SentSave): void {
  const own = handOf(request) ?? saveStampOf(request.idemKey ?? request.idem_key);
  const kept = getUnconfirmedWrites();
  const left = kept.filter((write) => !write.wordless || write.method !== request.method || write.path !== request.path || own === undefined || (handOf(write) ?? 0) >= own);
  if (left.length !== kept.length) persist(left);
}

/** Keeps `writes` in memory, and in browser storage when it takes them: true when it did. */
function persist(writes: LostWrite[]): boolean {
  getUnconfirmedWrites();
  cached = writes;
  // Storage unavailable: keep the memory copy and the last observed value.
  const raw = writes.length ? JSON.stringify(writes) : null;
  const stored = raw === null ? removePref(PREFS.lostWrites) : setPref(PREFS.lostWrites, raw);
  if (stored) cachedRaw = raw;
  for (const listener of listeners) listener();
  return stored;
}

export function subscribeRecovery(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab's change. Its stamp mark (saveOrder.ts) is written at every save and says nothing about recovery.
  const stored = (event: Event) => { if ((event as StorageEvent).key !== PREFS.saveStampMark.key) listener(); };
  window.addEventListener("storage", stored);
  return () => { listeners.delete(listener); window.removeEventListener("storage", stored); };
}

/** Synchronous protection before page exit or after a failed queue commit.
 * The same request key is retained until server/queue acknowledgement. */
export function rememberUnconfirmedWrite(detail: OfflineQueueFailedDetail): void {
  const current = getUnconfirmedWrites();
  const existing = detail.idemKey ? current.find((write) => write.idemKey === detail.idemKey) : undefined;
  // A late pagehide from the same in-flight write must not turn a known
  // refusal back into a retryable request.
  if (existing?.rejection || (detail.idemKey && rejectedEntries.some(write => write.idemKey === detail.idemKey))) return;
  const entry: LostWrite = {
    method: detail.method, path: detail.path, body: detail.body, idemKey: detail.idemKey,
    id: existing?.id ?? randomUUID(), life: PAGE_LIFE, ...(leaving || existing?.exited ? { exited: true } : {}),
    handed_at: existing ? existing.handed_at : handedAt(detail.idemKey),
    text: previewOf(detail.body), at: Date.now(), ...noteTextField(detail.body),
  };
  persist(existing ? current.map((write) => write.id === existing.id ? entry : write) : [...current, entry]);
}

export async function removeRecoveryWrite(id: string): Promise<void> {
  const group = rejectedGroups.get(id);
  if (group) {
    const gone = new Set<number>();
    try { for (const row of group) { await dismissRejectedWrite(row); gone.add(row.id); } }
    catch (cause) { receiveRejected(rejectedRows.filter(row => !gone.has(row.id))); throw new WriteStorageError(cause); }
    receiveRejected(rejectedRows.filter(row => !gone.has(row.id)));
    return;
  }
  persist(getUnconfirmedWrites().filter((write) => write.id !== id));
}

/** The words one stored request of a note carries, and the text they were typed on: a base the server never had
 *  (another refused save's text) is followed back (withoutRefusedBase). */
function wordsOf(request: { method: string; path: string; body: string | null }): Words {
  const own = parseFields(request.body);
  const traced = parseFields(withoutRefusedBase(request).body);
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  return { base: text(traced?.base_markdown), markdown: text(own?.markdown), title: text(own?.title) };
}

/** Whether an accepted save carried a card's words (cardFate.ts): "there" only when it carried every stored request the
 *  card stands for. */
function cardFate(write: LostWrite, sent: Words): Fate {
  if (write.method !== "PATCH" || !NOTE_SAVE_PATH.test(write.path)) return "not";
  const fates = (rejectedGroups.get(write.id) ?? [write]).map((request) => carriedBy(wordsOf(request), sent));
  if (fates.every((fate) => fate === "there")) return "there";
  return fates.some((fate) => fate !== "not") ? "partly" : "not";
}

/** A save as it was sent: from the page (`idemKey`) or from its queue row (`idem_key`). */
type SentSave = SaveRecord & { method: string; path: string; body: string | null; idemKey?: string | null; idem_key?: string | null };

/** Cards removed because an accepted save carried their words (not ones the person removed). */
const carried = new Set<string>();

/** Whether an accepted save carried the words of this card, which therefore went. */
export function wasCarried(cardId: string): boolean { return carried.has(cardId); }
registerModuleState({ name: "writeRecovery.carried", scope: "page", clear: () => carried.clear() });

/** A list of request keys kept in `pref`; an unreadable one is empty. */
function keysIn(pref: typeof PREFS.partlyCards | typeof PREFS.heldCardTexts): string[] {
  try {
    const keys: unknown = JSON.parse(getPref(pref) ?? "[]");
    return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
  } catch { return []; }
}
const partlyKeys = () => keysIn(PREFS.partlyCards);

/** Whether a save the server took held some of this card's words, not all of them. Kept across reloads. */
export function partlyInNote(write: LostWrite): boolean {
  return !!write.idemKey && partlyKeys().includes(write.idemKey);
}

/** How many partly-held cards are remembered; the oldest are forgotten (the card stays, without the sentence). */
const PARTLY_KEPT = 50;

/** The cards of these request keys say the note holds part of their words. */
export function rememberPartlyInNote(idemKeys: string[]): void {
  setPref(PREFS.partlyCards, JSON.stringify([...partlyKeys(), ...idemKeys].slice(-PARTLY_KEPT)));
  snapshot = [...snapshot];
  for (const listener of listeners) listener();
}

/** Whether a card holds a save handed over after `request`. An earlier save says nothing about it, even with the same
 *  words: one handed over between the two can still take them out again (typed, undone, redone while the first save was
 *  on its way). A record that does not say when it was handed over (an older build's) counts as earlier. */
function keptAfter(card: LostWrite, request: SentSave): boolean {
  const own = handOf(request) ?? saveStampOf(request.idemKey ?? request.idem_key);
  return own !== undefined && (rejectedGroups.get(card.id) ?? [card]).some((kept) => (handOf(kept) ?? 0) > own);
}

/** The server accepted a save of a note (`answer`: what it answered): every card whose words it carried goes. A failed removal leaves the card (a
 *  copy too many beats one too few) and never changes the save's outcome. */
async function settleNoteCards(request: SentSave, answer: unknown): Promise<void> {
  const sent = wordsOf(request), path = request.path;
  if (sent.markdown === undefined && sent.title === undefined) return;
  // All judged before any is removed: a card's base is traced through the other cards.
  const judged = getRecoveryWrites().filter((write) => write.path === path && !keptAfter(write, request)).map((write) => ({ write, fate: cardFate(write, sent) }));
  // After judging: the cards were judged on the bases they had when this save was made.
  const answered = (answer as { markdown?: unknown } | null)?.markdown;
  // The server holds what it answered with, and what a save that changed its base sent: it took that change, also
  // when it answers with another text (merged with another device's), and a save typed on it goes with it as base.
  rememberTextHeld(path, [answered, sent.markdown !== sent.base ? sent.markdown : undefined]);
  const partly = judged.flatMap(({ write, fate }) => fate === "partly" && write.idemKey && !partlyInNote(write) ? [write.idemKey] : []);
  if (partly.length) rememberPartlyInNote(partly);
  const held = judged.flatMap(({ write, fate }) => fate === "there" ? [write] : []);
  for (const write of held) {
    // Marked before the removal tells the listeners.
    carried.add(write.id);
    try { await removeRecoveryWrite(write.id); } catch { carried.delete(write.id); /* stays listed */ }
  }
}

/** How many refused requests whose text the server since took are remembered; the oldest are forgotten (a save made
 *  on that text is then sent with the refused one's base again, as before). */
const HELD_KEPT = 50;

/** Whether the server has had the text of this refused request: a later save of this device that it accepted sent
 *  exactly that text as a change, or was answered with it. A card stays for its own reasons (cardFate.ts: a card too many beats one too few); this is the
 *  other question, what a save made on that text goes with (withUnrefusedBase). Kept across reloads, by request key. */
function textHeld(idemKey: string | null | undefined): boolean {
  return !!idemKey && keysIn(PREFS.heldCardTexts).includes(idemKey);
}

/** The server has `texts` of a note (settleNoteCards says which): every refused request of that note holding one of
 *  them is one whose text the server has. What a save sent is not among them when its base is that same text: it
 *  changes nothing on the server. */
function rememberTextHeld(path: string, texts: readonly unknown[]): void {
  const kept = keysIn(PREFS.heldCardTexts);
  const now = refusedSavesOf("PATCH", path).flatMap(({ idemKey, body }) =>
    idemKey && !kept.includes(idemKey) && texts.some((text) => typeof text === "string" && parseFields(body)?.markdown === text) ? [idemKey] : []);
  if (now.length) setPref(PREFS.heldCardTexts, JSON.stringify([...kept, ...now].slice(-HELD_KEPT)));
}

/** Every refused request of `method` at `path` this device keeps (stored rows, and the copies not stored yet), in the
 *  order the saves were handed over (lib/saveOrder.ts). */
function refusedSavesOf(method: string, path: string): (SaveRecord & { idemKey?: string | null; body: string | null; made_at?: number | null })[] {
  return inSaveOrder([
    ...rowsInSaveOrder(rejectedRows.filter((row) => row.method === method && row.path === path)).map((row) => ({ idemKey: row.idem_key, body: row.body, handed_at: handOf(row), made_at: row.made_at })),
    ...getUnconfirmedWrites().filter((entry) => entry.rejection !== undefined && entry.method === method && entry.path === path),
  ]);
}

/** The merge base a save is sent with: a note's text (`base_markdown`) or an attribute's value — a drawing, a page
 *  layer (`base_value`). The rule (docs/architecture/note-writes.md "沒有被收下的文字不算數"):
 *  a value the server did not accept is not a value it holds, so it is never a save's three-way-merge base. A request
 *  whose base is the value of a refused save of the same thing (held in recovery, which outlives a reload) goes with
 *  that save's own base instead, followed back as far as it leads: newest refusal first, each at most once, because a
 *  save is typed on an earlier one. (By text alone, "befor" refused and then "before" refused lead to each other, and
 *  the walk can end on a text the server never had.) Refusals whose record does not say when they were handed over (an
 *  older build's) come after those, by number and then by their text alone. Without this the server reads
 *  what only the refused save held as "deleted by somebody else" and merges it away although nobody else wrote (saveTiming S4; a drawing: a
 *  queued save refused, the one queued after it — made from it — accepted), and the save then looks like it kept it.
 *  The base comes from many places (the editor's last accepted save, a row the store shows with this device's queued
 *  text laid over it after a reload, an exit save built on the save before it, a drawing saved while the one before it
 *  was queued); writeQueue applies this where every request leaves (sendRecorded and the drain), so all of them take one
 *  road. Any other request is returned as is. `body_change` is left alone: the server trusts it only when it turns the
 *  stored body into the new one. */
export function withoutRefusedBase<R extends { method: string; path: string; body: string | null }>(request: R): R {
  return withBaseVersion(withUnrefusedBase(request));
}

/** `withoutRefusedBase` says what base a save goes with; the version of that base (`based_on_version`, bodyVersions.ts) goes with it: one a save was made
 *  with is dropped when its base is replaced here (it names the version of another text), and a save that has none gets the one the server told us
 *  for its base text — the answer of the save it was queued behind (writeQueue drain). */
function withUnrefusedBase<R extends { method: string; path: string; body: string | null }>(request: R): R {
  const merged = MERGED_SAVES[request.method];
  const fields = merged ? parseFields(request.body) : null;
  if (!merged || !fields || typeof fields[merged.base] !== "string") return request;
  // A value the server answered with is one it holds (or held): a base made from it is right as it is, even when an
  // earlier save of that same value was refused (refused, then accepted later; an erase made from it must stay an erase).
  if (request.method === "PUT" && acceptedValues.get(request.path) === fields[merged.base]) return request;
  // A refused save of the same thing: the same request path (one note, one attribute of one note).
  // One whose text the server since took is not followed: that text is one it holds.
  // Only a save handed over before this one can be what its base was typed on; a request this page is making is stamped
  // here if it is not yet. A stored row (`idem_key`) that says no hand-over was queued by an older build, which may have
  // run after a newer one (a deploy rolled back): between such a row and another record the queue says which came first,
  // the one thing both builds write. A record that keeps no place (a refusal without words, a save refused before it had
  // a row) has its hand-over for one: a new row's place is that same clock (localDbWorker queuedAt).
  const record = request as SaveRecord & { idemKey?: string | null; idem_key?: string | null; made_at?: number | null };
  const own = "idem_key" in record ? handOf(record) ?? saveStampOf(record.idem_key) : handedAt(record.idemKey, handOf(record));
  // This save's text, and the texts typed on it.
  const typedOnThis = new Set([fields[merged.value]]);
  const earlier = refusedSavesOf(request.method, request.path).filter((write) => {
    const at = handOf(write);
    if (at !== undefined && own !== undefined) return at < own;
    const place = write.made_at ?? at;
    const ahead = place === undefined || record.made_at == null ? undefined : place < record.made_at;
    if (at !== undefined) return ahead === true;
    // An older build put a row it wrote late behind saves made after it: such a refusal still counts, unless it was
    // typed on this save.
    const refused = ahead === false ? parseFields(write.body) : null;
    if (!refused || !typedOnThis.has(refused[merged.base])) return true;
    typedOnThis.add(refused[merged.value]);
    return false;
  }).reverse();
  // Each refused save that leads somewhere: its text, and the base it was typed on.
  const steps = earlier.flatMap((write) => {
    const refused = textHeld(write.idemKey) ? null : parseFields(write.body);
    const to = refused?.[merged.base];
    return typeof to === "string" ? [{ from: refused![merged.value], to, madeAt: write.made_at }] : [];
  });
  const under = (text: string) => steps.filter((step) => step.from === text).map((step) => step.to);
  // Each refused save at most once, in the order given.
  const followed = (order: typeof steps) => order.reduce((text, step) => step.from === text ? step.to : text, fields[merged.base] as string);
  // Newest first; the undated ones by their number, which is mostly the order they were made in.
  let base = followed(steps);
  // With an undated record that order may be wrong (a row written late, an older build's save between two dated ones) and
  // end on a refused text. Then, whatever the order: a text the refused saves lead back to that is none of theirs. Where
  // they only undo each other there is none: then by their places in the queue, which both builds write, when each has one
  // (a refusal with no queue row has none, and the order given stands).
  if (earlier.some((write) => handOf(write) === undefined) && under(base).length) {
    const reached = new Set([fields[merged.base] as string]);
    let exit: string | undefined;
    for (const text of reached) { // a Set is walked to its end, what is added on the way included
      const next = under(text);
      if (!next.length) { exit = text; break; }
      for (const to of next) reached.add(to);
    }
    if (exit !== undefined) base = exit;
    else if (steps.every((step) => step.madeAt != null)) base = followed([...steps].sort((a, b) => b.madeAt! - a.madeAt!));
  }
  const { based_on_version: _ofReplacedBase, ...rest } = fields;
  return base === fields[merged.base] ? request : { ...request, body: JSON.stringify({ ...rest, [merged.base]: base }) };
}

/** The fields a save keeps its value and its merge base in, by method: a note save (PATCH of the note), an attribute's
 *  (PUT: a drawing, a page layer, a property). */
const MERGED_SAVES: Record<string, { value: string; base: string } | undefined> = {
  PATCH: { value: "markdown", base: "base_markdown" },
  PUT: { value: "value", base: "base_value" },
};

/** Per attribute (its PUT path: the node id is in it), the value in the server's last answer to a save of it this
 *  page saw (writeQueue: a send, a drain). Only ever compared with a base for that same path. */
const acceptedValues = new Map<string, string>();

/** Told the note of every save the server takes, however it was sent (the draft editor: draftActions), once the cards it carried are
 *  gone. `row`: the answer, where it is the note's row. */
type TakenListener = (nodeId: string, row: { id?: unknown; markdown?: unknown; updated_at?: string; deduped?: boolean } | null) => void;
const takenListeners = new Set<TakenListener>();
export function onNoteSaveTaken(listener: TakenListener): void { takenListeners.add(listener); }

/** The local copy takes the text of a note save the server took, for the fields it sent: the answer's value where the
 *  answer is the note's row (it holds another writer's lines the server merged in), else what was sent. Not for a replay (`deduped`: the key was
 *  committed before, possibly long ago, and the copy may hold newer text a sync brought since; that sync's cursor is past
 *  it, so no later delta brings it again): the note is read from the server instead.
 *  Never fails the save: a copy that could not be written is brought up by the next sync. */
function keepCopyText(id: string, body: string | null, answer: unknown): void {
  const failed = (error: unknown) => console.warn("[onden] the local copy did not take a saved text", error);
  const reply = answer as { id?: unknown; deduped?: unknown; title?: unknown; markdown?: unknown } | null;
  const deduped = reply?.deduped === true;
  const sent: Record<string, unknown> = parseFields(body) ?? {};
  // Only the fields this save sent: the answer is the row when the server took it, and a sync that came first may have
  // brought a newer value of a field not sent, which the copy already holds.
  const stored = (key: "title" | "markdown") => key in sent && reply?.id === id ? reply[key] ?? sent[key] : sent[key];
  const title = stored("title"), markdown = stored("markdown");
  const text = { ...(typeof title === "string" ? { title } : {}), ...(typeof markdown === "string" ? { markdown } : {}) };
  if (!deduped && !Object.keys(text).length) return;
  try { void (deduped ? readNoteAgain(id) : keepSentText(id, text)).catch(failed); }
  catch (error) { failed(error); }
}

/** The server accepted a save (`answer`: what it answered). Its value is one the server holds, so withoutRefusedBase
 *  never replaces a base equal to it; and an attribute's refused copy of exactly that value is resolved, not lost
 *  (as a note's card is by settleNoteCards): it leaves recovery, so after a reload it is not read as
 *  "a value the server never had" either. A failed removal leaves the entry (a copy too many beats one too few).
 *  Never throws: the save stays accepted whatever happens here. */
export async function settleAcceptedSave(request: SentSave, answer: unknown): Promise<void> {
  dropRefusedBases(request);
  // A queued save has no other writer of the local copy: without this, a reload would show the text from before, and type
  // on it, until a sync brought the server's. A direct save (noteWriter, through writeLifecycle) writes the copy again
  // after this returns, from the store row the answer settled: that later write is the one kept (both go to the copy in
  // the order they are made).
  const savedNote = request.method === "PATCH" && NOTE_SAVE_PATH.test(request.path) ? request.path.slice(request.path.lastIndexOf("/") + 1) : null;
  if (savedNote !== null) keepCopyText(savedNote, request.body, answer);
  // a note save's answer says which version of the note's text it holds: the next save made on that text names it
  rememberAnsweredBodyVersion(request, answer);
  // Cards go by what was sent, not by the answer (cardFate.ts).
  if (savedNote !== null) {
    await settleNoteCards(request, answer);
    const row = answer as Parameters<TakenListener>[1];
    for (const listener of takenListeners) listener(savedNote, row?.id === savedNote ? row : null);
  }
  // Attributes only: a note's answer is the whole note, whose text a later save may not be made from as it is.
  const value = request.method === "PUT" ? (answer as { value?: unknown } | null)?.value : undefined;
  if (typeof value !== "string") return;
  acceptedValues.set(request.path, value);
  // A copy storage could not remove stays in recovery (one too many beats one too few).
  await import("./refusedValueSettle").then((m) => m.dropRefusedCopies(request.path, value)).catch(() => {});
}

export function confirmRecoveredWrite(idemKey: string): void {
  const current = getUnconfirmedWrites();
  if (current.some((write) => write.idemKey === idemKey)) {
    persist(current.filter((write) => write.idemKey !== idemKey));
  }
}

export function setRecoveryWriteKey(id: string, idemKey: string): void {
  persist(getUnconfirmedWrites().map((write) => write.id === id ? { ...write, idemKey } : write));
}
