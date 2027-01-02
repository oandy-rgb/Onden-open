// Quick capture (記一筆): open it, type, send. Nothing is asked first — not what
// kind of note, not where it goes.
//
// Where a capture goes is shown as one quiet line beside the title (「放進：收件匣」).
// With no place named it goes to the account's one setting (captureDestination:
// the inbox, today's journal, or one note), which is changed in Settings and
// nowhere else. Tapping the line picks a place for THIS capture only; it is
// forgotten after the next send, so the line never remembers a place behind the
// person's back and never follows the note that happens to be open.
//
// A capture is a real note (it can be tagged, linked, filed): the typed text is
// its body and its first line the title. In the inbox it is a top-level note
// with the capture module's tag and the `_captured` flag, created in ONE
// request (tag_ids + attributes), so it never exists half-made. The text may
// carry a #tag, a [[note, or a day word (captureText.ts); all optional.
//
// A line read as a task shows its day (and deadline) with the weekday, before
// and after sending; tapping it picks another one (ReadDays).
//
// The box clears after a send and stays open for the next one. The text is a
// draft kept across closing and reloading (cleared by a send); a failed send
// keeps it and the client ids, so a retry cannot make a second note.
//
// A capture that is nothing but one web address (bareHttpUrl; a link shared
// alone, its page title above it, counts too) becomes a bookmark while online:
// the server fetches the page's title, summary and picture (POST /api/bookmark),
// then the note gets the capture's place. Offline, or when the server does not
// make it, the text is saved as an ordinary capture instead, link and all.
//
// Other kinds (a note started as handwriting or a board, a file or photo) are the small icons
// beside the box: they create through the shared create entry
// (hooks/useNodeCreation), then give the new note the same place. 「更多…」 opens
// the full create sheet.
//
// Web Speech API is wired with a runtime feature-check; where it exists the mic
// toggle appears. Recognition results are appended live as interim text and
// committed on `result.isFinal` so the textarea stays the source of truth.

import { randomUUID } from "../../lib/uuid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageOff, Mic, MicOff, X } from "lucide-react";
import { getLocale, systemLanguageTag } from "../../lib/i18n";
import { getApiBase, type ContentNode, type Tag } from "../../lib/api";
import { addToast } from "../../lib/appStore";
import { canPlaceUnder, captureWriter, dayNotes, findTagIdByPath, noteWriter, propertyWriter, tagWriter, taskWriter, uploadMedia, usePendingWrites, WriteActionError, writeErrors } from "../../lib/data";
import { bareHttpUrl, type IncomingShare } from "../../lib/share";
import { useT } from "../../lib/i18n";
import { useCapabilities } from "../../lib/capabilities";
import { formatChord } from "../../lib/shortcuts";
import { useDailyNotesEnabled, useModuleFilter, useTasksEnabled } from "../../hooks/useModuleFilter";
import { PREFS, getPref, removePref, setPref } from "../../lib/prefs";
import { canHoldNewNotes } from "../../lib/newNoteTarget";
import { createKindsFor, type NoteStart } from "../../lib/createKinds";
import { isSystemTag } from "../../lib/systemNodes";
import { isEnterKey } from "../../lib/keys";
import { dayAndClock } from "../../lib/localDate";
import { useToday } from "../../hooks/useToday";
import { nearWeekdayLabel } from "../../lib/timeLabels";
import type { CreateFn } from "../../hooks/useNodeCreation";
import { Button, DatePicker, Img, keepFocus, Pressable, Sheet, SheetHeader, TextArea } from "../../components/ui";
import { ellipsize } from "@onden/markdown";
import { noteNamed } from "../../lib/noteNamed";
import { createQuickTask, quickTaskFromReading } from "../taskParts";
import CaptureWherePicker from "./CaptureWherePicker";
import { captureDestinationPref, captureDestinationWords, destinationOf, usableDestination, type CaptureDestination } from "./captureDestination";
import { dictate, readCapture, withoutLink, type Dictated } from "./captureText";
import { CAPTURED_ATTRIBUTE, ensureInboxTagId, inboxTagId } from "./inbox";
import { OPEN_QUICK_CAPTURE_EVENT, type OpenQuickCapture } from "./openQuickCapture";
import "./QuickCapture.css";
import { forgetSharedArrival } from "../../lib/captureArrival";
import { displayTitle } from "../../lib/noteLabel";
import { onWindow } from "../../lib/globalEvents";
import { windowGlobal } from "../../lib/pageEnvironment";
import { useHasKeyboard } from "../../hooks/useKbdHint";
import { nodeIndexOf } from "../../lib/nodeIndex";

// The typed text outlives closing the sheet and reloading the page: Esc, the
// close button and a click outside only hide it. Cleared by a successful send
// or by deleting the text. Scoped to the signed-in account.
// If storage is unavailable the draft lives until the page closes.
function loadDraft(): string {
  return getPref(PREFS.quickCaptureDraft) ?? "";
}

/** False when the draft did not land. */
function storeDraft(text: string): boolean {
  return text.trim() ? setPref(PREFS.quickCaptureDraft, text) : removePref(PREFS.quickCaptureDraft);
}

export type QuickCaptureProps = {
  online: boolean;
  nodes: ContentNode[];
  tags: Tag[];
  /** The shared create entry (hooks/useNodeCreation): the small icons beside the box make the kinds it lists (lib/createKinds). */
  create: CreateFn;
  /** 「更多…」: the full create sheet (the shell's); the box closes, its draft kept. */
  onMore: () => void;
  /** Reload the notes (after the inbox tag was made, so it joins the tag list). */
  onRefresh: () => Promise<void> | void;
  /** Web Share Target hand-off: when non-null the sheet opens on mount with
   *  this text already in the box (BuilderApp consumes `?capture=1&title=&
   *  text=&url=` once at boot and passes the joined payload down). */
  initialDraft?: string | null;
  /** 「分享 → Onden」 (lib/share/shareInbox.ts): each new share opens the
   *  sheet with its text added to the box and its images attached; when the
   *  page title arrives (`titledDraft`) it replaces the inserted text. */
  share?: IncomingShare | null;
  /** Open on mount: QuickCaptureHost mounts the box on the first request to open it. */
  startOpen?: boolean;
  /** OpenQuickCapture.intoSpace of the request that loaded the box. */
  startSpace?: string;
};

// An attached image's markdown, as the editor inserts an uploaded image
// (OverviewEditor): the native app needs the server's address in front.
function imageMarkdown(file: File, url: string): string {
  const base = getApiBase();
  const src = url.startsWith("/") && base ? `${base}${url}` : url;
  const alt = file.name.replace(/\.[^.]+$/, "").replace(/^shared-\d+$/, "").replace(/[[\]]/g, "");
  return `![${alt}](${src})`;
}

/** A thumbnail of an image waiting to be uploaded with the capture. */
function AttachedImage({ file, onRemove, disabled }: { file: File; onRemove: () => void; disabled: boolean }) {
  const t = useT();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <li className="quick-capture-image">
      {src ? <Img src={src} alt={file.name} /> : <span className="quick-capture-image-name">{file.name}</span>}
      <Pressable
        type="button"
        className="quick-capture-image-remove"
        onClick={onRemove}
        disabled={disabled}
        aria-label={t("Remove image {name}", { name: file.name })}
      >
        <X size={12} />
      </Pressable>
    </li>
  );
}

/** The days a task reading carries. */
type TaskDays = { when_date: string | null; deadline: string | null };
type DayField = keyof TaskDays;
const DAY_FIELDS: readonly DayField[] = ["when_date", "deadline"];

/** A day the words were read as, with its weekday; tapped, the app's date picker changes it. */
function ReadDays({ days, disabled, onPick }: { days: TaskDays; disabled?: boolean; onPick: (field: DayField, day: string) => void }) {
  const t = useT();
  const today = useToday();
  return DAY_FIELDS.map((field) => {
    const value = days[field];
    if (!value) return null;
    const day = nearWeekdayLabel(value, today);
    return (
      <DatePicker key={field} className="quick-capture-day" value={value} today={today} disabled={disabled}
        label={t(field === "deadline" ? "Deadline date" : "Which day")} dayText={field === "deadline" ? t("Due {day}", { day }) : day}
        onChange={(next) => { if (next) onPick(field, next); }} />
    );
  });
}

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> & { length: number } }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type RecognitionCtor = new () => Recognition;

function getRecognitionCtor(): RecognitionCtor | null {
  return windowGlobal<RecognitionCtor>("SpeechRecognition") ?? windowGlobal<RecognitionCtor>("webkitSpeechRecognition") ?? null;
}

function nowTimeString(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

// A captured node's title = its first line (trimmed), so the node is findable
// at a glance; falls back to the capture time for a bodyless/odd input.
function deriveTitle(text: string): string {
  const first = text.trim().split("\n", 1)[0]!.trim();
  if (!first) return nowTimeString();
  return ellipsize(first, 60);
}

/** The address a capture is made a bookmark of: the text is one web address
 *  alone, or it is still exactly how a link shared alone was put in the box. */
function bookmarkUrlOf(text: string, sharedLink: { url: string; drafts: readonly string[] } | null): string | null {
  const typed = bareHttpUrl(text);
  if (typed) return typed;
  return sharedLink && sharedLink.drafts.some((draft) => draft.trim() === text.trim()) ? sharedLink.url : null;
}

/** The other kinds, from the shared create list (lib/createKinds); before them, the note kind's starts other than its text
 *  (the box is the text). */
const KIND_IDS = ["upload"] as const;

/** Where a capture lands, once its place is settled: under a note, or in the inbox. */
type Landing = { parentId: string | null; inbox: boolean };

export default function QuickCapture({ online, nodes, tags, create, onMore, onRefresh, initialDraft = null, share = null, startOpen = false, startSpace }: QuickCaptureProps) {
  const hasKeyboard = useHasKeyboard();
  const t = useT();
  const journalOn = useDailyNotesEnabled();
  const tasksOn = useTasksEnabled();
  captureDestinationPref.useKeepInSync();
  const { value: storedDestination } = captureDestinationPref.useValue();
  // Live count of queued, not-yet-synced writes — lets the offline hint name a
  // CONCRETE number ("N waiting to sync") instead of a vague reassurance, so a
  // capture made offline is verifiably safe (reads the existing pending-writes
  // store; no parallel queue).
  const pendingWrites = usePendingWrites();
  // A share-target arrival opens the sheet immediately, prefilled — the whole
  // point of "share to Onden" is zero extra taps before the text is editable.
  const [open, setOpen] = useState(initialDraft != null || startOpen);
  const [text, setText] = useState(() => {
    const saved = loadDraft();
    // A shared item never replaces an unsaved draft; it goes after it.
    if (!initialDraft?.trim()) return saved || (initialDraft ?? "");
    return saved.trim() ? `${saved}\n\n${initialDraft}` : initialDraft;
  });
  // A share is in `text` from the render that sets this: once that text is stored,
  // the copy kept for a reload would only put the words in twice.
  const [sharePut, setSharePut] = useState(false);
  useEffect(() => { if (storeDraft(text) && sharePut) forgetSharedArrival(); }, [text, sharePut]);
  const [busy, setBusy] = useState(false);
  // Images attached by a share. They upload on send (uploads are online-only:
  // a file is too large for the offline write queue, lib/data/media.ts), and
  // live until the page closes — unlike the text, they are not kept as a draft.
  const [images, setImages] = useState<File[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  // Uploaded addresses, so a retried send does not upload an image twice.
  const uploadedRef = useRef(new Map<File, string>());
  // The share last put in the box, and whether its fetched title was used.
  const appliedShareRef = useRef<{ id: number; titled: boolean } | null>(null);
  // A link shared alone, with the texts it was put in the box as: saved
  // unchanged, the box makes that bookmark (bookmarkUrlOf).
  const sharedLinkRef = useRef<{ url: string; drafts: string[] } | null>(null);
  useEffect(() => {
    if (!share) return;
    const applied = appliedShareRef.current;
    if (applied?.id !== share.id) {
      appliedShareRef.current = { id: share.id, titled: share.titledDraft != null };
      const draft = share.titledDraft ?? share.draft;
      sharedLinkRef.current = share.bookmarkUrl ? { url: share.bookmarkUrl, drafts: [share.draft, ...(share.titledDraft ? [share.titledDraft] : [])] } : null;
      // Like the GET hand-off: a share never replaces what is in the box.
      if (draft) setText((current) => current.trim() ? `${current}\n\n${draft}` : draft);
      setSharePut(true);
      if (share.images.length) setImages((current) => [...current, ...share.images]);
      setSkipped(share.skipped);
      setOpen(true);
      return;
    }
    // The page title came after the sheet opened: swap it in, unless the
    // user already changed that text.
    const { draft, titledDraft } = share;
    if (!applied.titled && titledDraft && draft) {
      applied.titled = true;
      sharedLinkRef.current?.drafts.push(titledDraft);
      setText((current) => current.includes(draft) ? current.replace(draft, () => titledDraft) : current);
    }
  }, [share]);

  const { canEdit } = useCapabilities(online);
  // A note may hold a capture when it exists, is a plain note (not a tag, a
  // board or a system row) and this person may write under it (lib/data
  // placement, audit D101): the server refuses a note under a tag (409) and a
  // note in a space where the person only reads (403).
  const noteCanHold = useCallback((noteId: string) => {
    const note = nodeIndexOf(nodes).get(noteId);
    return !!note && canHoldNewNotes(note) && canPlaceUnder(note, undefined, { canEdit });
  }, [nodes, canEdit]);
  // The account's setting, or — for this capture only — what was picked on the
  // line above the box. The pick is dropped after a send.
  const [picked, setPicked] = useState<CaptureDestination | null>(null);
  const [intoSpace, setIntoSpace] = useState(startSpace);
  // Opened for a space: its inbox, until a place is picked. No task or bookmark is made there, both of which go to the
  // person's own space.
  const destination = useMemo<CaptureDestination>(
    () => usableDestination(picked ?? (intoSpace ? { kind: "inbox" } : destinationOf(storedDestination)), { journalOn, noteCanHold }),
    [picked, intoSpace, storedDestination, journalOn, noteCanHold],
  );
  const placeName = captureDestinationWords(destination, nodes);
  const [choosing, setChoosing] = useState(false);
  // What the last send did; a task also says its days, which can still be changed.
  const [sent, setSent] = useState<{ message: string; task?: TaskDays & { id: string } } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<Recognition | null>(null);
  // Client ids for the capture being attempted; reused while the input is the
  // same so a retry cannot create a second note (see send below).
  const attemptRef = useRef<{ key: string; captureId: string } | null>(null);

  const speechAvailable = getRecognitionCtor() !== null;

  // F5.2 — global ⌘⇧N, the phone's ＋ and the palette open the box. A custom
  // event keeps those callers out of this component's state (openQuickCapture).
  useEffect(() => {
    const handler = (event: Event) => {
      setSent(null);
      setIntoSpace((event as CustomEvent<OpenQuickCapture | undefined>).detail?.intoSpace);
      setOpen(true);
    };
    return onWindow(OPEN_QUICK_CAPTURE_EVENT, handler);
  }, []);

  /** The box takes nothing more from the recording: it was sent or closed. */
  const endDictation = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) return;
    recognitionRef.current = null;
    rec.onresult = rec.onerror = rec.onend = null;
    try { rec.abort(); } catch { /* ignore */ }
    setListening(false);
  }, []);
  useEffect(() => { if (open) return endDictation; }, [open, endDictation]);

  const stopListening = useCallback(() => {
    try { recognitionRef.current?.stop(); } catch { /* ignore */ }
    setListening(false);
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) return;
    endDictation(); // a recording stopped by the button may still be delivering
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = systemLanguageTag();
    // `event.results` lists every sentence of this recording again each time:
    // the first `written` finished ones are already in the box.
    let written = 0;
    let dictated: Dictated = { text: "", from: 0, to: 0 };
    rec.onresult = (event) => {
      let finals = "";
      let interim = "";
      let finished = 0;
      for (let i = 0; i < event.results.length; i++) {
        const r = event.results[i]!;
        if (!r.isFinal) interim += r[0].transcript;
        else if (++finished > written) finals += r[0].transcript;
      }
      written = finished;
      const before = dictated;
      const next: Dictated = { text: "", from: 0, to: 0 };
      dictated = next;
      // `before` is filled by the updater queued ahead of this one.
      setText((current) => Object.assign(next, dictate(current, before, finals.trim(), interim.trim())).text);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      // start() throws if called while another instance is running
      setListening(false);
    }
  }, [endDictation]);

  // What the words mean, shown before sending so a dated line is not a surprise.
  const reading = useMemo(() => {
    return readCapture(text, { ...dayAndClock(), locale: getLocale(), tasksOn });
  }, [text, tasksOn]);
  // Days picked over the ones read: each holds while the words still read as the day it replaced.
  const [pickedDays, setPickedDays] = useState<Partial<Record<DayField, { read: string | null; day: string }>>>({});
  // Pictures make the capture a note, so it reads as no task.
  const readTask = images.length === 0 && !intoSpace ? reading.task : null;
  // What was said about the draft follows it, however it changed (typing, speech, a share, a send); adjusted
  // while rendering, so no frame shows the old line beside the new words.
  const [followed, setFollowed] = useState({ text, images, readTask });
  if (followed.text !== text || followed.images !== images || followed.readTask !== readTask) {
    setFollowed({ text, images, readTask });
    // Something new in the box: the last send's line and days go, so they cannot be taken for this one's.
    if (text.trim() || images.length) setSent(null);
    // A pick is gone for good once the draft no longer reads as the day it replaced (emptied, added to, a note).
    setPickedDays((current) => Object.fromEntries(DAY_FIELDS.flatMap((field) =>
      current[field] && current[field].read === readTask?.[field] ? [[field, current[field]]] : [])));
  }
  const task = useMemo(() => {
    if (!readTask) return null;
    const days = { ...readTask };
    for (const field of DAY_FIELDS) {
      const picked = pickedDays[field];
      if (picked && picked.read === days[field]) days[field] = picked.day;
    }
    return days;
  }, [readTask, pickedDays]);
  const pickDay = (field: DayField, day: string) => {
    if (!readTask) return;
    setPickedDays((current) => ({ ...current, [field]: { read: readTask[field], day } }));
    textareaRef.current?.focus();
  };
  /** A day changed after sending: shown at once, and put back only when the change is refused. Any other failure
   *  (signed out, retryable, local storage) leaves the new day in the task list and the queue, so this line keeps it too. */
  const moveSentTask = async (id: string, field: DayField, from: string | null, day: string) => {
    textareaRef.current?.focus();
    const show = (was: string | null, now: string | null) => setSent((current) =>
      current?.task?.id === id && current.task[field] === was ? { ...current, task: { ...current.task, [field]: now } } : current);
    show(from, day);
    try {
      await taskWriter.patch(id, { [field]: day });
    } catch (e) {
      if (writeErrors.classify(e) === "rejected") show(day, from);
      writeErrors.report(e, addToast);
    }
  };

  /** Settles where a capture goes: the note it goes under (today's journal is
   *  found or started first), or the inbox. Needs the inbox tag's id for the
   *  inbox, which the server makes the first time. */
  const landingFor = useCallback(async (place: CaptureDestination): Promise<Landing & { tagId: string | null }> => {
    if (place.kind === "note") return { parentId: place.noteId, inbox: false, tagId: null };
    if (place.kind === "today") {
      // Found or started like the topbar's Today button: sent now when online,
      // queued otherwise; a refusal rejects (already reported by the writer).
      // A device that does not know the personal space yet refuses with a
      // sentence (dayNotes PersonalSpaceUnknownError); the text stays in the box.
      const today = await dayNotes.openToday();
      return { parentId: today!.node.id, inbox: false, tagId: null };
    }
    return { parentId: null, inbox: true, tagId: await ensureInboxTagId(tags) };
  }, [tags]);

  // Capture mints a REAL NOTE: the typed text is its body, the first line its
  // title — so it is immediately taggable, linkable and fileable. The note is
  // created by the note writer, so it enters the store and the local mirror at
  // once and a capture made offline is queued and replayed on reconnect. We mint
  // client-side UUIDs up front, so a queued POST carries a known id.
  //
  // Until the note is accepted (or durably queued), a failure keeps the input
  // for a retry, and the retry reuses the same client ids so it can never
  // create a second note or day note. Once it is accepted the capture is done.
  // The one thing offline cannot do: the first capture to the inbox needs the tag the server makes. Save refuses (text kept),
  // and the hint under the box must say so instead of promising "saved locally".
  const inboxUnready = (place: CaptureDestination) => place.kind === "inbox" && !online && !inboxTagId(tags);
  // A `[[` name is only looked up on send, and a task needs no inbox.
  const inboxNeedsConnection = !reading.link && !readTask && inboxUnready(destination);
  const send = async () => {
    if ((!text.trim() && images.length === 0) || busy) return;
    if (images.length > 0 && !online) {
      addToast(t("Images need a connection to upload. Connect, then save — or remove the images."), "error");
      return;
    }
    endDictation();
    setBusy(true);
    let savedPlace = placeName;
    let madeTask: (TaskDays & { id: string }) | undefined;
    let madeInboxTag = false;
    const linkOnly = online && images.length === 0 && !intoSpace ? bookmarkUrlOf(text, sharedLinkRef.current) : null;
    try {
      const bookmarked = linkOnly ? await saveBookmark(linkOnly) : null;
      if (bookmarked) {
        // Placed where the box said, or (its place refused, already reported) saved where the server put it.
        finishSend({ message: bookmarked === "placed" ? t("Saved to {place}", { place: savedPlace }) : t("Saved") }, false);
        return;
      }
      // Shared images upload first and go under the text as image embeds.
      const embeds: string[] = [];
      for (const file of images) {
        let url = uploadedRef.current.get(file);
        if (!url) {
          url = await uploadMedia(file);
          uploadedRef.current.set(file, url);
        }
        embeds.push(imageMarkdown(file, url));
      }

      if (task && !linkOnly) {
        // "tomorrow 3pm hand in the report": a task, as the Tasks quick-add makes it.
        const { id } = await createQuickTask(quickTaskFromReading(task));
        madeTask = { id, when_date: task.when_date, deadline: task.deadline };
      } else {
        // [[note: honoured when a note of that title is found and a capture may go
        // under it; otherwise the capture waits in the inbox, words and all.
        let place = destination;
        let words = reading.text;
        if (reading.link) {
          const target = noteNamed(reading.link.name, nodes, noteCanHold);
          if (target) {
            place = { kind: "note", noteId: target.id };
            savedPlace = displayTitle(target.title);
            words = withoutLink(words, reading.link.token);
          } else {
            place = { kind: "inbox" };
            savedPlace = captureDestinationWords(place, nodes);
          }
        }
        // The inbox's tag is made by the server the first time; the text stays in the box until then.
        if (inboxUnready(place)) throw new WriteActionError(t("Connect once to set up the inbox. Your text is kept."));
        const body = [words, embeds.join("\n")].filter(Boolean).join("\n\n");
        // Same input → same ids, so a retry after a refused or lost request is
        // deduplicated by the server (the id doubles as the Idempotency-Key).
        const attemptKey = `${place.kind}:${place.kind === "note" ? place.noteId : ""}\u0000${reading.text}\u0000${embeds.join("\n")}`;
        if (attemptRef.current?.key !== attemptKey) {
          attemptRef.current = { key: attemptKey, captureId: randomUUID() };
        }
        const { captureId } = attemptRef.current;
        const hadInboxTag = inboxTagId(tags) !== null;
        const landing = await landingFor(place);
        madeInboxTag = landing.inbox && !hadInboxTag;
        // #tags that exist are applied in the same request; the others stay text.
        const textTagIds = reading.tagPaths.flatMap((path) => {
          const id = findTagIdByPath(tags, path);
          const tag = tags.find((candidate) => candidate.id === id);
          return id && tag && !isSystemTag(tag) && !tag.schema_module ? [id] : [];
        });
        await noteWriter.create({
          id: captureId, title: deriveTitle(words), markdown: body, parent_id: landing.parentId,
          tagIds: [...(landing.tagId ? [landing.tagId] : []), ...textTagIds],
          attributes: [{ key: CAPTURED_ATTRIBUTE, value: "true" }],
          ...(intoSpace && !landing.parentId ? { space_id: intoSpace } : {}),
        });
      }
    } catch (e) {
      // Nothing was created: keep the text so the user can retry (same ids).
      // A writer failure was already reported; writeErrors.report ignores it.
      writeErrors.report(e, addToast);
      setBusy(false);
      return;
    }
    finishSend(madeTask ? { message: t("Saved as a task"), task: madeTask } : { message: t("Saved to {place}", { place: savedPlace }) }, madeInboxTag);
  };

  /** The box after an accepted (or durably queued) capture: emptied for the next one. */
  function finishSend(saved: NonNullable<typeof sent>, refresh: boolean) {
    attemptRef.current = null;
    sharedLinkRef.current = null;
    setText("");
    setImages([]);
    setSkipped([]);
    uploadedRef.current.clear();
    setPicked(null);
    setSent(saved);
    setBusy(false);
    textareaRef.current?.focus();
    if (refresh) void onRefresh();
  }

  /** A web address alone, made a bookmark by the server and given the capture's
   *  place. Null when the server did not make it (offline after all, the
   *  request failed): nothing exists yet, and the caller saves the text as an
   *  ordinary capture so the link is kept. Once the server has made it, it is
   *  saved: a place that then cannot be given is reported by its writer
   *  ("unplaced"), and the bookmark is not made a second time. */
  async function saveBookmark(url: string): Promise<"placed" | "unplaced" | null> {
    const landing = await landingFor(destination);
    let id: string;
    try {
      id = await captureWriter.bookmark(url);
    } catch {
      return null;
    }
    // The server put it at the top level: the store learns of it first (a move
    // needs the note), then it goes where the capture goes, tagged like one.
    // A failed reload is not a failed save: the move below then says so.
    await Promise.resolve(onRefresh()).catch(() => {});
    const placed = await Promise.allSettled([
      landing.parentId ? noteWriter.patch(id, { parent_id: landing.parentId }) : null,
      landing.tagId ? tagWriter.apply(id, landing.tagId) : null,
      propertyWriter.set(id, CAPTURED_ATTRIBUTE, "true"),
    ]);
    const refused = placed.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    for (const result of refused) writeErrors.report(result.reason, addToast);
    return refused.length ? "unplaced" : "placed";
  }

  // Handwriting, a file or photo, a bookmark: the shared create entry makes the
  // note; in the inbox it then gets the tag and the flag like a typed capture.
  // The list is read here, in the box that loads on use, so it is not in the boot JS.
  const isImported = useModuleFilter();
  const kinds = useMemo(() => {
    const allKinds = createKindsFor(isImported);
    return [
      ...allKinds.flatMap((kind) => (kind.starts ?? []).filter((choice) => choice.start !== "text").map((choice) => ({
        key: `${kind.id}:${choice.start}`, id: kind.id, start: choice.start as NoteStart | undefined, label: choice.label, Icon: choice.Icon, needsServer: kind.needsServer,
      }))),
      ...allKinds.filter((kind) => (KIND_IDS as readonly string[]).includes(kind.id))
        .map((kind) => ({ key: kind.id, id: kind.id, start: undefined, label: kind.label, Icon: kind.Icon, needsServer: kind.needsServer })),
    ];
  }, [isImported]);
  const createKind = async (kindId: string, start?: NoteStart) => {
    if (busy) return;
    setBusy(true);
    try {
      const landing = await landingFor(destination);
      setOpen(false);
      setPickedDays({}); // the box keeps its words; what was picked for this capture went with it
      const id = await create(kindId, { parentId: landing.parentId, ...(start ? { start } : {}) });
      if (id) {
        if (landing.tagId) await tagWriter.apply(id, landing.tagId);
        await propertyWriter.set(id, CAPTURED_ATTRIBUTE, "true");
      }
    } catch (e) {
      writeErrors.report(e, addToast);
    } finally {
      setBusy(false);
    }
  };

  const imagesWaitForConnection = images.length > 0 && !online;
  const close = () => { if (!busy) setOpen(false); };

  if (!open) return null;
  return (
    <>
      <Sheet label={t("Quick capture")} className="quick-capture-overlay" busy={busy} onClose={() => setOpen(false)} initialFocus={textareaRef} cardClassName="quick-capture-sheet" steady={choosing}>
        <SheetHeader title={t("Quick capture")} onClose={close} actions={!choosing &&
          <Button variant="ghost" className="quick-capture-place" onClick={() => setChoosing(true)} disabled={busy}
            title={t("Choose where this one goes")}>
            <span>{t("Goes to: {place}", { place: placeName })}</span>
          </Button>} />

        {choosing ? (
          <div className="quick-capture-choosing">
            <CaptureWherePicker online={online} nodes={nodes} current={destination} journalOn={journalOn}
              onPick={(next) => { setPicked(next); setChoosing(false); }} onClose={() => setChoosing(false)} />
            <p className="quick-capture-hint">{t("Only for this capture. Change the usual place in Settings.")}</p>
            <div className="quick-capture-footer">
              <Button onClick={() => setChoosing(false)}>{t("Back")}</Button>
            </div>
          </div>
        ) : (
          <>
            <TextArea
              ref={textareaRef}
              className="quick-capture-textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Keyboard-only capture: ⌘/Ctrl+↵ sends, Esc (ui/Modal) closes and keeps the
                // draft — so the whole flow (⌘⇧N → type → ⌘↵) never leaves the keyboard.
                if (isEnterKey(e) && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); }
              }}
              placeholder={t("What's on your mind?")}
              rows={5}
              // Not `disabled`: the box keeps the cursor (and a phone its keyboard) while it sends.
              readOnly={busy}
            />

            {task && (
              <div className="quick-capture-reading" onMouseDown={keepFocus}>
                <p className="quick-capture-hint quick-capture-task" role="status">{t("Will be saved as a task: {title}", { title: task.title })}</p>
                <ReadDays days={task} disabled={busy} onPick={pickDay} />
              </div>
            )}
            {images.length === 0 && !intoSpace && reading.unread && <p className="quick-capture-hint quick-capture-task" role="status">{t("Didn't understand this part: “{piece}”. It will be saved as a note.", { piece: reading.unread })}</p>}
            {/* A press on a day leaves the cursor in the box, so closing the picker gives it back there. */}
            {sent && (
              <div className="quick-capture-reading" onMouseDown={keepFocus}>
                <p className="quick-capture-saved" role="status">{sent.message}</p>
                {sent.task && <ReadDays days={sent.task} onPick={(field, day) => void moveSentTask(sent.task!.id, field, sent.task![field], day)} />}
              </div>
            )}

            {images.length > 0 && (
              <ul className="quick-capture-images" aria-label={t("Attached images")}>
                {images.map((file, index) => (
                  <AttachedImage
                    key={`${index}-${file.name}`}
                    file={file}
                    disabled={busy}
                    onRemove={() => setImages((current) => current.filter((f) => f !== file))}
                  />
                ))}
              </ul>
            )}
            {skipped.length > 0 && (
              <div className="quick-capture-hint quick-capture-skipped" role="status">
                <ImageOff size={16} />
                {t("Not attached (not an image Onden can store): {names}", { names: skipped.join("、") })}
              </div>
            )}

            <footer className="quick-capture-footer">
              <div className="quick-capture-kinds">
                {kinds.map((kind) => (
                  <Pressable key={kind.key} type="button" className="quick-capture-kind"
                    disabled={busy || (!online && kind.needsServer)}
                    title={!online && kind.needsServer ? t("Needs a connection") : t(kind.label)}
                    aria-label={t(kind.label)}
                    onClick={() => void createKind(kind.id, kind.start)}>
                    <kind.Icon size={20} aria-hidden="true" />
                  </Pressable>
                ))}
                {speechAvailable && (
                  <Pressable
                    type="button"
                    className={`quick-capture-kind quick-capture-mic${listening ? " active" : ""}`}
                    onClick={() => listening ? stopListening() : startListening()}
                    disabled={busy}
                    aria-pressed={listening}
                    aria-label={listening ? t("Stop voice input") : t("Start voice input")}
                    title={listening ? t("Stop voice input") : t("Start voice input")}
                  >
                    {listening ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
                  </Pressable>
                )}
              </div>
              <Pressable type="button" className="quick-capture-more" onClick={() => { setOpen(false); onMore(); }} disabled={busy}>{t("More…")}</Pressable>
              <Pressable
                type="button"
                className="quick-capture-save"
                onMouseDown={keepFocus}
                onClick={() => void send()}
                disabled={(!text.trim() && images.length === 0) || busy || imagesWaitForConnection}
              >
                {busy ? t("Saving…") : t("Save")}
              </Pressable>
            </footer>
            {imagesWaitForConnection && (
              <div className="quick-capture-hint quick-capture-images-offline" role="status">
                {t("Images need a connection to upload. Connect, then save — or remove the images.")}
              </div>
            )}
            {online ? (
              hasKeyboard && <div className="quick-capture-hint quick-capture-hint--kbd">
                <kbd>{formatChord("$mod+enter")}</kbd> {t("Save")} · <kbd>esc</kbd> {text.trim() ? t("Close, keep the draft") : t("Close")}
              </div>
            ) : (
              // Offline captures are queued and replay on reconnect — no longer a
              // dead-end. The hint reassures AND, once writes are actually
              // queued, names the concrete count so the capture is verifiably
              // safe (not just a promise).
              <div className="quick-capture-hint">
                {inboxNeedsConnection ? t("Connect once to set up the inbox. Your text is kept.") : t("Offline — saved locally, will sync on reconnect.")}
                {pendingWrites > 0 && (
                  <span className="quick-capture-pending">{t("{n} change(s) waiting to sync", { n: pendingWrites })}</span>
                )}
              </div>
            )}
          </>
        )}
      </Sheet>
    </>
  );
}
