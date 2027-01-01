import { NOTE_INK_ATTR, decodeInk, notePages, type InkPages, type noteDoc } from "@onden/markdown/ink";
import { decodeNotePages, encodeNotePages, type NotePages } from "@onden/markdown/note-pages";
import { InkNotebook, InkSaver } from "../../lib/ink";
import { keepReplacedPdfInk, reads, saveNotePages, type InkSaveOptions } from "../../lib/data";
import { t } from "../../lib/i18n";
import { register as registerLive } from "../../lib/liveInvalidation";
import { onRemoteNoteInk, type RemoteNoteInk } from "../../lib/drawingChanges";
import { buildNoteBook, type FileState } from "./notePagesBook";
import { registerModuleState } from "../../lib/moduleState";

/** Both sides edit from the latest list, including between renders and after an async confirmation. */
export class PageList {
  private readers = new Set<() => void>();
  private state: { list: NotePages; shapes: Record<string, FileState> };
  /** Another device pointed pages shown here at another PDF. The strokes name pages, not files, so what is drawn here must not
   *  reach the new file: "settling" until the pen that is down lifts (the book keeps that drawing for the person), then "locked":
   *  both panes read-only until the note is opened again. */
  private replacement: "settling" | "locked" | null = null;
  constructor(private nodeId: string, list: NotePages, public value: string) {
    this.state = { list, shapes: {} };
  }
  snapshot = () => this.state;
  replacedPdf = () => this.replacement !== null;
  locked = () => this.replacement === "locked";
  // File handles belong to their panes. Geometry survives closing the pane that found it.
  measured(file: string, shape: FileState) {
    if (shape.status !== "ready" || this.state.shapes[file]) return;
    this.state = { ...this.state, shapes: { ...this.state.shapes, [file]: shape } };
    for (const read of this.readers) read();
  }
  subscribe = (read: () => void) => {
    this.readers.add(read);
    return () => { this.readers.delete(read); };
  };
  write(next: NotePages) {
    if (this.replacement) return;
    const value = encodeNotePages(next);
    void saveNotePages(this.nodeId, value, this.value);
    this.publish(next, value);
  }
  /** `next` is the list as stored (here, or by another device): every pane edits from it from now on. */
  publish(next: NotePages, value: string) {
    this.value = value;
    this.state = { ...this.state, list: next };
    for (const read of this.readers) read();
  }
  /** A run that keeps its page keys (its `keyPrefix`, else its id) but names another file: the pages here are of the old one. */
  replacedBy(next: NotePages): boolean {
    const files = new Map<string, string>();
    for (const run of this.state.list.runs) if (run.kind === "pdf") files.set(run.keyPrefix ?? run.id, run.file);
    return next.runs.some((run) => run.kind === "pdf" && files.has(run.keyPrefix ?? run.id) && files.get(run.keyPrefix ?? run.id) !== run.file);
  }
  /** `whenSettled` runs its argument once no pen is down. */
  lock(whenSettled: (done: () => void) => void) {
    if (this.replacement) return;
    this.replacement = "settling";
    whenSettled(() => { this.replacement = "locked"; for (const read of this.readers) read(); });
  }
}

export class OpenBook {
  readonly saver: InkSaver;
  readonly list: PageList | null;
  private notebook?: InkNotebook;
  private isOpen: () => boolean = () => false;
  /** What other devices changed that this book has not taken yet (a book that lists PDF pages: the list and the strokes are
   *  read together, so a read that failed or could not be shown leaves this owed until the next chance). */
  private owed = false;
  private reading: Promise<void> | null = null;
  private signalled = false;
  constructor(private readonly nodeId: string, readonly pages: InkPages, base: ReturnType<typeof noteDoc>, list: NotePages | null, readonly listValue: string) {
    this.saver = new InkSaver(NOTE_INK_ATTR, undefined, undefined, (_node, stored) => this.remote(stored));
    this.saver.rebase(nodeId, base);
    this.list = list && new PageList(nodeId, list, listValue);
  }
  // A listed book starts with the expanded PDF pages, never the sparse ink envelope.
  layOut(pages: InkPages) {
    return this.notebook ??= new InkNotebook(pages);
  }
  currentPages() {
    return this.notebook?.snapshot() ?? this.pages;
  }

  /** Called by the registry once this is the open book of its note: other devices' changes reach it (a sync delta) and it asks
   *  again when the connection comes back. Returns the stop. `isOpen` says whether the book still is the open one. */
  attach(isOpen: () => boolean, onDelta: (listener: (rows: RemoteNoteInk) => void) => () => void): () => void {
    this.isOpen = isOpen;
    const stops = [onDelta((rows) => { if (rows.ink !== undefined || this.list) this.remote(rows.ink); })];
    if (this.list) stops.push(registerLive("reconnect", () => this.catchUp(), { onOnline: true }));
    return () => { this.isOpen = () => false; for (const stop of stops) stop(); };
  }

  /** Another device changed the note (a sync delta, or the server's answer to a save held strokes this book does not show). A
   *  plain notebook takes the strokes as given; a book that lists PDF pages is owed one read of the list and the strokes together
   *  (reads.notes.listedInk, for both panes), which is the only way its remote content gets in. */
  private remote(stored: string | null | undefined) {
    if (!this.isOpen()) return;
    if (!this.list) {
      if (typeof stored === "string") this.saver.takeRemote(this.nodeId, stored, (text) => this.show(text) === "taken");
      return;
    }
    if (this.list.replacedPdf()) return;
    this.owed = true;
    if (this.reading) this.signalled = true;
    else void this.catchUp();
  }

  /** Reads what the server holds if this book is owed that. A read that cannot be made (queued writes, offline, slow) or taken
   *  (a pen down, unsaved work) keeps it owed for the next delta, answer, reconnect or save. */
  private catchUp(): Promise<void> {
    if (this.reading) return this.reading;
    if (!this.owed || !this.isOpen()) return Promise.resolve();
    this.signalled = false;
    const read = reads.notes.listedInk(this.nodeId).then((server) => {
      if (server && this.isOpen() && this.receive(server) && !this.signalled) this.owed = false;
    }).catch(() => {}).finally(() => {
      this.reading = null;
      if (this.signalled && this.owed) void this.catchUp();
    });
    return this.reading = read;
  }

  /** What the book would show if it were opened now with `stored` as the strokes (and `list` as its page list): the notebook
   *  takes it only when that is what it shows plus strokes other devices drew and another order (InkNotebook.adopt). */
  private show(stored: string | null, list = this.list?.snapshot().list): ReturnType<InkNotebook["adopt"]> {
    if (!this.notebook) return "wait";
    const drawing = decodeInk(stored);
    if (drawing.kind === "pdf") return "wait";
    const sparse = notePages(drawing.kind === "page" ? drawing.doc : null);
    const layout = this.list ? buildNoteBook(list!, sparse, this.list.snapshot().shapes) : null;
    if (layout && (!layout.settled || layout.missing.length)) return "wait";
    const adopted = this.notebook.adopt(layout ? layout.pages : sparse);
    this.setBehind(adopted === "behind");
    return adopted;
  }

  /** The server's book is something this screen cannot take (see InkNotebook.adopt): it stays as it is, and says so. */
  private behind = false;
  private behindReaders = new Set<() => void>();
  isBehind = () => this.behind;
  watchBehind = (read: () => void) => {
    this.behindReaders.add(read);
    return () => { this.behindReaders.delete(read); };
  };
  private setBehind(value: boolean) {
    if (value === this.behind) return;
    this.behind = value;
    for (const read of this.behindReaders) read();
  }

  /** What the server holds of the list and the strokes, as one read: false while it cannot be shown yet (still owed). A book the
   *  server holds something else of ("behind") is read too: the screen says so, and the next delta owes the next read. A stroke names a
   *  page, not a file, so a list that sends a page to another file is told by the list alone, and then nothing more is taken. Page
   *  order and strokes change together or not at all. */
  private receive(server: { pages: string | null; ink: string | null }): boolean {
    const list = this.list!;
    const decoded = decodeNotePages(server.pages);
    if (list.replacedPdf() || server.pages === null || !decoded.ok) return true;
    if (list.replacedBy(decoded.pages)) {
      list.lock((done) => this.notebook ? this.notebook.session.whenSettled(done) : done());
      return true;
    }
    let adopted: ReturnType<InkNotebook["adopt"]> = "wait";
    this.saver.takeRemote(this.nodeId, server.ink, (stored) => {
      adopted = this.show(stored, decoded.pages);
      if (adopted !== "taken") return false;
      if (server.pages !== list.value) list.publish(decoded.pages, server.pages!);
      return true;
    });
    return adopted !== "wait";
  }

  /** The drawing of this book, edited. Strokes drawn on pages of a PDF another device replaced are for the old file: they are kept
   *  for the person, not saved. While the book is owed a read it asks first, so a save made after the PDF was replaced does not
   *  reach the new file; that read takes nothing while the save waits (InkSaver.later), so the book stays owed and takes it at
   *  the next delta, answer or reconnect. When it cannot be asked (offline) the save goes on as it always did. */
  save(doc: NonNullable<ReturnType<typeof noteDoc>>, options?: InkSaveOptions) {
    const save = this.saver.later(this.nodeId);
    const send = () => {
      if (!this.list?.replacedPdf()) return save.send(doc, options);
      save.drop();
      keepReplacedPdfInk(this.nodeId, doc, t("The PDF was replaced. These strokes were not sent to the new PDF."));
    };
    if (this.owed && this.list && !this.list.replacedPdf()) void this.catchUp().then(send);
    else send();
  }
}

type Reader = (adding: boolean) => void;
/** `stop`: the book's subscriptions to what other devices say about the note (OpenBook.attach). */
type Entry = { generation: number; readers: Set<Reader>; adding: boolean; book?: OpenBook; stop: () => void };
const books = new Map<string, Entry>();
registerModuleState({ name: "handwritingBooks", scope: "workspace", clear: () => { for (const entry of books.values()) entry.stop(); books.clear(); } });

/** Whether `entry` still is the open book of `nodeId`: not left, not replaced by a restored version, not being rebuilt by an import. */
const isOpen = (nodeId: string, entry: Entry, book: OpenBook) =>
  books.get(nodeId) === entry && entry.book === book && !entry.adding && entry.readers.size > 0;

/** Join before loading so even a slow reader closes for a PDF import. Each pane still checks format locks. */
export function watchBook(nodeId: string, generation: number, read: Reader) {
  const current = books.get(nodeId);
  if (current?.generation !== generation) current?.stop();
  const entry: Entry = current?.generation === generation ? current : { generation, readers: new Set(), adding: false, stop: () => {} };
  books.set(nodeId, entry);
  entry.readers.add(read);
  read(entry.adding);
  const notify = (adding: boolean) => {
    entry.adding = adding;
    for (const reader of entry.readers) reader(adding);
  };
  const forget = () => { entry.stop(); books.delete(nodeId); };
  return {
    join(create: () => OpenBook) {
      if (!entry.book) {
        const book = entry.book = create();
        entry.stop = book.attach(() => isOpen(nodeId, entry, book), (listener) => onRemoteNoteInk(nodeId, listener));
      }
      return entry.book;
    },
    beginImport() {
      if (entry.adding || entry.book?.list?.replacedPdf() || books.get(nodeId) !== entry) return;
      notify(true);
      return () => {
        entry.stop();
        entry.book = undefined;
        if (books.get(nodeId) === entry) notify(false);
        if (!entry.readers.size && books.get(nodeId) === entry) forget();
      };
    },
    release() {
      entry.readers.delete(read);
      if (!entry.readers.size && !entry.adding && books.get(nodeId) === entry) forget();
    },
  };
}
