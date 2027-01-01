// What happens to words a page had when a live-editing room stopped hearing it. Decided here and nowhere else
// (docs/architecture/realtime-collab.md §9).
//
// THE RULE. A room gives each page that joins a `clientId`, and that page's changes are a list under it (`pending`).
//  - Only the page that made a `clientId` ever adds to that id's list.
//  - Any page may hand a list to the room, exactly as it is, at any time and any number of times: the room takes each entry
//    once, by its place in the list, and refuses a list whose entry is not the one it took (backend collab/engine.ts).
// So nobody has to find out whether the page that made a list is alive, frozen or gone: there is nothing to get wrong.
// Words outside a list (typed on a record another page made) are written only by the page that typed them; a page that
// merely finds such words puts them in the recovery panel. No page writes another page's words with an ordinary save.
//
// Saving the maker's text the ordinary way is not safe either: the room may already have some of the list, stored or not,
// and a merge then holds it twice. So the list goes to the room; only when no room can tell (the server restarted, the room
// failed) is the note read, and then:
//  - the note is exactly the list's end, or there is nothing of this page's own: done;
//  - for the maker, the note is a text it went through itself with only its own typing since: save onto that;
//  - otherwise write nothing and keep the version for the person ("keep").
//
// Where the page's own backend keeps a copy of the note apart from the server (`ownCopy`, one of the owner's joined devices:
// docs/architecture/proposals/coedit-own-copy-devices-2026-12-24.md §3.2), that copy may lack what the room has, and a save
// onto it of words the room took would hold them twice. So it is written only when nothing on the screen is from the room and
// not yet on the device: no batch possibly on its way, nothing taken in since `base`. Otherwise the list goes to the room, and
// where no room can tell, the version is kept for the person: never matched up by this rule.
// Nothing here writes. The caller (draftRoomHold) does what the verdict says, and keeps the record on this device until
// one is reached.

import { ChangeSet, Text } from "@codemirror/state";
import { PREFS, getPref, getPrefJson, removePref, setPrefJson } from "../prefs";
import { keyedPref, keyedPrefIds } from "../keyedPrefs";
import { changedSpan } from "../changedSpan";
import { HANDBACK_MAX_UPDATES } from "@onden/markdown/contract";
import { liveEditOf, type ListGraph, type LiveEdit } from "@onden/markdown/replay";

export type RoomLeft = {
  noteId: string;
  /** The editor's id in the room: what the room knows its changes by. */
  clientId: string;
  /** The room version the editor had taken in. */
  version: number;
  /** Whether any of it is this editor's own typing (false: only other people's words the note did not hold yet). */
  own: boolean;
  /** The text before the first change that was not known stored. */
  base: string;
  /** The room's changes the editor took in since `base`, in order (ChangeSet JSON): they lead to the text at `version`. */
  steps: unknown[];
  /** How many of `steps` lead up to and include the last one that is not this editor's. A text before that point is no
   *  base to write over: the page's text holds another person's words the note would not, and their page brings them. */
  others: number;
  /** The list: this editor's changes the room had not confirmed, made one after another from the text at `version`, in the form
   *  its engine sends them. */
  pending: unknown[];
  /** Set only where the list is not changes of text (engine B, whose entries are edits that name what they were made on). */
  graph?: ListGraph;
  /** The text `pending` leads to. */
  end: string;
  /** What was typed after that and is not in the list (yet), as one change from `end` to `text` (ChangeSet JSON; null: nothing). */
  since: unknown;
  /** The page's text now. */
  text: string;
  /** Set where the page's backend keeps its own copy of the note (CollabJoin `own_copy`). `mayBeInRoom`: something on the screen
   *  may have come through the room and not be on the device (a batch possibly on its way, or anything taken in since `base`). */
  ownCopy?: { mayBeInRoom: boolean };
  /** Set where what is left goes as a typing record and not by this list (engine B, a room that said what its text holds): a text the
   *  note holds, the room's edits since, and the day each writer was made. `pending` follows `edits`. */
  typing?: { epoch: string; base: string; heads: string[]; edits: LiveEdit[]; born: Record<string, string> };
  /** When the record was last written on this device. */
  at?: number;
};

/** `read`: the text given is the note's as the server read it out. False: the best this page knows, which the note may never have been. */
export type LeaveVerdict =
  /** The server has the list; `current` is the note as it reads now (with anyone else's words). */
  | { kind: "stored"; current: string; read: boolean }
  /** The ordinary save is safe, merged onto `base`. */
  | { kind: "save"; base: string; read: boolean }
  /** It cannot be told: write nothing, keep the version for the person, show `current`. */
  | { kind: "keep"; current: string; read: boolean }
  /** The server cannot be asked now. */
  | { kind: "wait" };

type LeaveServer = {
  /** True once the note holds every change given; false when no room can tell. */
  handBack(noteId: string, clientId: string, version: number, changes: unknown[]): Promise<boolean>;
  current(noteId: string): Promise<string>;
  failure(error: unknown): "behind" | "refused" | "gone" | "offline";
};

/** A room asked to slow down is asked this many times before the note itself is read instead. */
const BUSY_TRIES = 8;

/** `left` after the page's text became `text`. Called for every edit, so what did not change is never rewritten: one span
 *  from `end` to a text edited in two places would delete and re-insert what lies between, and another person's words put
 *  there meanwhile would leave that in the note twice. */
export function typedSince(left: RoomLeft, text: string): RoomLeft {
  if (text === left.text) return left;
  const change = ChangeSet.of(changedSpan(left.text, text), left.text.length);
  return { ...left, own: true, since: (left.since ? ChangeSet.fromJSON(left.since).compose(change) : change).toJSON(), text };
}

/** What was typed since becomes one more entry of the list, never changed after. ONLY for the page that made `clientId`
 *  (the rule above), and before the record is written: what is on the device is then all in the list. */
export function addToList(left: RoomLeft): RoomLeft {
  if (!left.since) return left;
  const next = { ...left, end: left.text, since: null };
  if (!left.graph) return { ...next, pending: [...left.pending, left.since] };
  const made = left.graph.made + 1;
  const edit = liveEditOf(left.clientId, made, left.graph.heads, ChangeSet.fromJSON(left.since), Text.of(left.end.split("\n")));
  // (typed and taken back: an edit of nothing is one the room does not take)
  if (edit.ops.length === 0) return next;
  return { ...next, pending: [...left.pending, edit], graph: { shown: [...left.graph.shown, left.since], made, heads: [edit.id] } };
}

/** The texts the page went through from which `end` differs by this editor's own typing alone. */
function ownLineage(left: RoomLeft): Set<string> {
  let doc = Text.of(left.base.split("\n"));
  const seen = new Set<string>();
  const changes = [...left.steps, ...left.graph?.shown ?? left.pending];
  for (let i = 0; ; i++) {
    if (i >= left.others) seen.add(doc.toString());
    if (i === changes.length) return seen;
    doc = ChangeSet.fromJSON(changes[i]).apply(doc);
  }
}

/** A device's page with nothing on the screen that came through the room and is not on the device (see the top). */
const onlyHere = (left: RoomLeft): boolean => !!left.ownCopy && !left.ownCopy.mayBeInRoom;

/** Hands `left`'s list to the server. `maker`: this page made its `clientId` (only that page may save onto what the note reads). */
export async function askAboutLeft(left: RoomLeft, server: LeaveServer, maker: boolean, tries = 0): Promise<LeaveVerdict> {
  // (decided before the room is asked: once the list has gone to it, the words may be there)
  if (maker && onlyHere(left)) return { kind: "save", base: left.base, read: false };
  try {
    // (more than the server reads: it would refuse the whole of it, so the note itself answers)
    if (left.pending.length <= HANDBACK_MAX_UPDATES && await server.handBack(left.noteId, left.clientId, left.version, left.pending)) {
      // (only to show others' words at once; the sync brings them in any case)
      return await server.current(left.noteId).then((current) => ({ kind: "stored", current, read: true }), () => ({ kind: "stored", current: left.end, read: false }));
    }
  } catch (error) {
    const why = server.failure(error);
    if (why === "offline" || (why === "behind" && tries < BUSY_TRIES)) return { kind: "wait" };
    // refused or gone: the note itself answers below (and an ordinary save of a lost note is refused and kept in recovery)
  }
  let current: string;
  try { current = await server.current(left.noteId); }
  catch (error) {
    const why = server.failure(error);
    if (why !== "refused" && why !== "gone") return { kind: "wait" };
    return maker && !left.ownCopy ? { kind: "save", base: left.base, read: false } : { kind: "keep", current: left.base, read: false };
  }
  // nothing of this editor's to bring: the others' words are their pages' to keep
  if (current === left.end || !left.own) return { kind: "stored", current, read: true };
  try {
    if (maker && !left.ownCopy && ownLineage(left).has(current)) return { kind: "save", base: current, read: true };
  } catch { /* a record that does not add up tells nothing */ }
  return { kind: "keep", current, read: true };
}

// ── the records on this device ─────────────────────────────────────────────

const slot = (id: string) => keyedPref(PREFS.roomLeft, id);

/** One entry per record, so writing one never rewrites another (two tabs share this storage). */
export const leftRecords = {
  entries: (): [string, RoomLeft][] => keyedPrefIds(PREFS.roomLeft).flatMap((id): [string, RoomLeft][] => {
    const left = getPrefJson(slot(id));
    return left && typeof left === "object" ? [[id, left as RoomLeft]] : [];
  }),
  /** False when this browser's storage did not take it: the text then lives only in memory (and an older record stays,
   *  which is harmless: its list is the front of the newer one). */
  put: (id: string, left: RoomLeft): boolean => setPrefJson(PREFS.roomLeftMade, true) && setPrefJson(slot(id), { ...left, at: Date.now() }),
  /** `handled`: only if it still reads so; the page that writes it may have written more meanwhile. */
  drop(id: string, handled?: RoomLeft): void {
    if (handled && getPref(slot(id)) !== JSON.stringify(handled)) return;
    removePref(slot(id));
  },
};
