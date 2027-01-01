// Strokes and page order another device saved, arriving at a handwriting tab that is open (modules/handwriting/openBook,
// lib/ink/notebook adopt, lib/ink/surfaceSaver takeRemote). One shared notebook per book: both panes repaint from it at once,
// the history stays this device's, nothing is written because of what arrived, and anything that is not "the same book plus
// their strokes (and another order)" leaves the screen and the next save's merge exactly as they were.
import { afterEach, describe, expect, it, vi } from "vitest";
import { blankPageRecord, decodeInk, encodeInk, mergeInk, noteDoc, notePages, withPageDoc, type InkPages } from "@onden/markdown/ink";
import { decodeNotePages, encodeNotePages, type NotePages } from "@onden/markdown/note-pages";
import { InkEngine, InkModel, emptyInkDocument, type InkDocument } from "../lib/ink";
import { OpenBook, watchBook } from "../modules/handwriting/openBook";
import { buildNoteBook, pagesToStore } from "../modules/handwriting/notePagesBook";
import { announceDrawingChangesOf, onRemoteNoteInk } from "../lib/drawingChanges";
import { clearModuleState } from "../lib/moduleState";
import { reads } from "../lib/data";
import { saveInk } from "../lib/data/inkWriter";
import * as recovery from "../lib/data/writeRecovery";

const dropped = vi.fn();
vi.mock("../lib/data/inkWriter", async (original) => ({
  ...await original<typeof import("../lib/data/inkWriter")>(),
  saveInk: vi.fn(),
  keepUnsentInk: (_node: string, doc: unknown, _base: unknown, options: { into?: object }) => ({
    kept: options.into ?? { first: doc, drop: async () => dropped(), release: () => {} }, written: Promise.resolve(true),
  }),
}));

const engineWith = (doc: InkDocument | null = null, paint = vi.fn()) => {
  const engine = new InkEngine({
    committedRenderer: { kind: "canvas2d", commitStrokes: paint, setView() {}, resize() {}, destroy() {} },
    wetCanvas: document.createElement("canvas"),
    manageCanvasSize: false,
  });
  engine.load(doc);
  return engine;
};
const withStroke = (id: string): InkDocument => ({ ...emptyInkDocument(), strokes: [{ id, toolId: "pen", color: "#000", size: 4, points: [[1, 1], [9, 9]] }] });
const plus = (doc: InkDocument, ...ids: string[]): InkDocument => ({ ...doc, strokes: [...doc.strokes, ...ids.flatMap((id) => withStroke(id).strokes)] });
const ids = (doc: InkDocument) => doc.strokes.map((s) => s.id);
const sync = (nodeId: string, rows: Record<string, string>) =>
  announceDrawingChangesOf({ attributes: { upsert: Object.entries(rows).map(([key, value]) => ({ node_id: nodeId, key, value })) } });

afterEach(() => { vi.restoreAllMocks(); });

describe("a plain handwriting book: strokes that came back with a save's answer", () => {
  it.each(["added", "answered after the offline queue sent it", "pen down", "unsaved edit in the other pane", "redo waiting", "server changed my stroke", "history put back"])("%s", async (scenario) => {
    const watcher = watchBook(`note-${scenario}`, 0, () => {});
    const book = watcher.join(() => new OpenBook("note", notePages(null), null, null, ""));
    const notebook = book.layOut(book.pages);
    const { session } = notebook;
    const paintA = vi.fn(), paintB = vi.fn();
    const a = engineWith(null, paintA), b = engineWith(null, paintB);
    session.attach("page", a, 1);
    session.attach("page", b, 1);
    const mine = { strokeIds: ["local"], shapeIds: [] };
    a.load(withStroke("local"));
    a.moveItems(mine, 10, 0);
    if (scenario === "redo waiting") a.undo();
    const local = noteDoc(notebook.edit((pages) => session.apply(pages))!)!;
    const sent = encodeInk(local);
    // What the server stored: this save merged into what another device saved meanwhile.
    const theirs = scenario === "server changed my stroke" ? plus(withStroke("remote")) : withStroke("remote");
    const stored = mergeInk(null, encodeInk(theirs), scenario === "server changed my stroke" ? encodeInk({ ...local, strokes: [{ ...local.strokes[0]!, color: "#f00" }] }) : sent).value;
    const write = vi.mocked(saveInk).mockClear();
    const answer = { status: "synced" as const, sent, stored };
    write.mockResolvedValueOnce(scenario === "answered after the offline queue sent it" ? { status: "queued", later: Promise.resolve(answer) } : answer);
    book.saver.save("note", local);
    if (scenario === "history put back") book.saver.rebase("note", local);
    if (scenario === "pen down") session.pointerDown();
    if (scenario === "unsaved edit in the other pane") b.moveItems(mine, 1, 0);
    const before = a.serialize();
    const read = vi.fn();
    notebook.subscribe(read);
    paintA.mockClear();
    paintB.mockClear();
    await write.mock.results[0]!.value;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(write).toHaveBeenCalledTimes(1);
    if (scenario === "added" || scenario === "answered after the offline queue sent it") {
      expect(ids(a.serialize()).sort()).toEqual(["local", "remote"]);
      expect(b.serialize()).toEqual(a.serialize());
      expect(paintA).toHaveBeenCalledTimes(1);
      expect(paintB).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
      expect(noteDoc(notebook.snapshot())).toEqual(a.serialize());
      // It is not an edit: nothing is waiting to be saved, and the history is this device's.
      expect(session.apply(notebook.snapshot())).toBe(notebook.snapshot());
      expect(b.undo()).toBe(true);
      expect(a.serialize().strokes[0]!.points[0]).toEqual([1, 1]);
      expect(ids(a.serialize()).sort()).toEqual(["local", "remote"]);
      expect(b.undo()).toBe(false);
      expect(a.redo()).toBe(true);
      // The next save is made from what the server holds, not from the book as it was.
      b.moveItems(mine, 2, 0);
      const next = noteDoc(notebook.edit((pages) => session.apply(pages))!)!;
      write.mockResolvedValueOnce({ status: "synced", sent: encodeInk(next), stored: encodeInk(next) });
      book.saver.save("note", next);
      expect(write).toHaveBeenLastCalledWith("note", next, stored, expect.anything());
    } else {
      expect(read).not.toHaveBeenCalled();
      expect(a.serialize()).toEqual(before);
      expect(ids(a.serialize())).not.toContain("remote");
      expect(b.canRedo()).toBe(scenario === "redo waiting");
    }
    a.destroy();
    b.destroy();
    watcher.release();
  });

  it("an undone snap keeps its stroke's id, so a stroke arriving under that id is not drawn twice", () => {
    const model = new InkModel();
    const stroke = withStroke("drawn").strokes[0]!;
    model.snapStrokeToShape(stroke, { id: "shape", kind: "line", color: "#000", size: 4, start: [1, 1], end: [9, 9] } as never);
    expect(model.takeStrokes({ ...model.serialize(), strokes: [stroke] })).toBeNull();
    expect(model.takeStrokes({ ...model.serialize(), strokes: withStroke("elsewhere").strokes })).not.toBeNull();
  });
});

describe("a plain handwriting book: a sync delta", () => {
  it("paints once across both panes, ignores its own echo, and uses the delivered text as the next base", () => {
    const left = watchBook("n", 0, () => {});
    const right = watchBook("n", 0, () => {});
    const book = left.join(() => new OpenBook("n", notePages(null), null, null, ""));
    const notebook = book.layOut(book.pages);
    const a = engineWith(), b = engineWith();
    notebook.session.attach("page", a, 1);
    notebook.session.attach("page", b, 1);
    const read = vi.fn();
    notebook.subscribe(read);
    const stored = encodeInk(withStroke("remote"));
    const write = vi.mocked(saveInk).mockClear();
    notebook.session.pointerDown();
    sync("n", { note_ink: stored });
    expect(read, "the pen is down: nothing moves under it").not.toHaveBeenCalled();
    notebook.session.pointerUp();
    sync("n", { note_ink: stored });
    sync("n", { note_ink: stored });
    expect(read).toHaveBeenCalledTimes(1);
    expect(encodeInk(a.serialize())).toBe(stored);
    expect(encodeInk(b.serialize())).toBe(stored);
    expect(b.undo(), "their stroke is not in this device's history").toBe(false);
    expect(write).not.toHaveBeenCalled();
    const next = plus(a.serialize(), "extra");
    write.mockResolvedValueOnce({ status: "rejected" });
    book.saver.save("n", next);
    expect(write).toHaveBeenCalledWith("n", next, stored, expect.anything());
    left.release();
    right.release();
    a.destroy();
    b.destroy();
  });

  it("takes strokes on several pages together, or none: unsaved work on one, a page added, or a stroke taken away stops all", () => {
    const initial: InkPages = { version: 1, pages: { page: blankPageRecord("page"), second: { ...blankPageRecord("second"), doc: withStroke("old") } }, order: ["page", "second"] };
    const base = noteDoc(initial)!;
    for (const scenario of ["both", "off screen", "unsaved work", "a page added", "a stroke taken away"]) {
      const watcher = watchBook(scenario, 0, () => {});
      const book = watcher.join(() => new OpenBook(scenario, notePages(base), base, null, ""));
      const notebook = book.layOut(book.pages);
      const first = engineWith(), second = engineWith(withStroke("old"));
      notebook.session.attach("page", first, 1);
      if (scenario !== "off screen") notebook.session.attach("second", second, 1);
      const start = notebook.snapshot();
      let remote = withPageDoc(withPageDoc(start, "page", withStroke("one")), "second", plus(withStroke("old"), "two"));
      if (scenario === "a page added") remote = { ...remote, pages: { ...remote.pages, third: { ...blankPageRecord("third"), doc: withStroke("three") } }, order: ["page", "second", "third"] };
      if (scenario === "a stroke taken away") remote = withPageDoc(remote, "second", emptyInkDocument());
      if (scenario === "unsaved work") second.load(withStroke("fresh"));
      const stored = encodeInk(noteDoc(remote)!);
      sync(scenario, { note_ink: stored });
      if (scenario === "both" || scenario === "off screen") {
        expect(ids(first.serialize()), scenario).toEqual(["one"]);
        expect(ids(notebook.snapshot().pages.second!.doc), scenario).toEqual(["old", "two"]);
        if (scenario === "both") expect(ids(second.serialize())).toEqual(["old", "two"]);
        expect(book.saver.settledInk(scenario)).toBe(stored);
      } else {
        expect(notebook.snapshot(), scenario).toBe(start);
        expect(first.serialize().strokes, scenario).toEqual([]);
        expect(book.saver.settledInk(scenario), scenario).toBe(encodeInk(base));
      }
      // Only what reopening can show says so; unsaved work or a pen down only waits.
      expect(book.isBehind(), scenario).toBe(scenario === "a page added" || scenario === "a stroke taken away");
      watcher.release();
      first.destroy();
      second.destroy();
    }
  });
});

describe("a book that lists PDF pages", () => {
  const file = "/api/media/abc123.pdf";
  const run = { kind: "pdf" as const, id: "r1", file, from: 1, to: 1 };
  const blank = { kind: "blank" as const, id: "blank" };
  const list: NotePages = { version: 1, runs: [run, blank] };
  const key = "r1:1";
  const shape = { status: "ready" as const, shape: { count: 1, ratio: () => 1.2 } };
  const original = withStroke("existing");
  const added = plus(original, "remote");
  /** The note_ink the server holds for `pages` with `doc` on the PDF page, as the pane would store it. */
  const stored = (pages: NotePages, doc: InkDocument, more?: (laid: InkPages) => InkPages) => {
    const layout = buildNoteBook(pages, notePages(null), { [file]: shape });
    return encodeInk(noteDoc(pagesToStore(more ? more(withPageDoc(layout.pages, key, doc)) : withPageDoc(layout.pages, key, doc), layout))!);
  };

  /** An open book with one pane (two engines on the PDF page: the other pane's), its server read stubbed. */
  function open(id: string, base: string | null, server: { pages: string | null; ink: string | null } | null | Promise<{ pages: string | null; ink: string | null } | null>) {
    const read = vi.spyOn(reads.notes, "listedInk").mockImplementation(async () => server);
    const watcher = watchBook(id, 0, () => {});
    const decoded = decodeInk(base);
    const doc = decoded.kind === "page" ? decoded.doc : null;
    const book = watcher.join(() => new OpenBook(id, notePages(doc), doc, list, encodeNotePages(list)));
    book.list!.measured(file, shape);
    const notebook = book.layOut(buildNoteBook(list, book.pages, { [file]: shape }).pages);
    const a = engineWith(original), b = engineWith(original), other = engineWith();
    notebook.session.attach(key, a, 1.2);
    notebook.session.attach(key, b, 1.2);
    notebook.session.attach("blank", other, 1.4);
    return { watcher, book, notebook, a, b, other, read, close: () => { watcher.release(); for (const e of [a, b, other]) e.destroy(); } };
  }

  it("a save answered with another device's stroke shows it on the PDF page in both panes", async () => {
    const base = stored(list, original);
    let reply!: (server: { pages: string; ink: string }) => void;
    const v = open("answered", base, new Promise((resolve) => { reply = resolve; }));
    v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
    const mine = noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!;
    const theirs = stored(list, plus(original, "remote"));
    const merged = mergeInk(base, theirs, encodeInk(mine)).value;
    vi.mocked(saveInk).mockClear().mockResolvedValueOnce({ status: "synced", sent: encodeInk(mine), stored: merged });
    reply({ pages: encodeNotePages(list), ink: merged });
    v.book.saver.save("answered", mine);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ids(v.a.serialize()).sort()).toEqual(["existing", "remote"]);
    expect(v.b.serialize()).toEqual(v.a.serialize());
    expect(v.b.undo(), "the move is this device's, and goes").toBe(true);
    expect(ids(v.a.serialize()).sort()).toEqual(["existing", "remote"]);
    expect(v.book.saver.settledInk("answered")).toBe(merged);
    v.close();
  });

  it("the first stroke on an empty PDF book appears in both panes, in one step, without a write", async () => {
    const remote = stored(list, withStroke("remote"));
    const v = open("first", null, { pages: encodeNotePages(list), ink: remote });
    v.a.load(null); v.b.load(null);
    const read = vi.fn();
    v.notebook.subscribe(read);
    const write = vi.mocked(saveInk).mockClear();
    sync("first", { note_ink: remote });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(ids(v.a.serialize())).toEqual(["remote"]);
    expect(v.b.serialize()).toEqual(v.a.serialize());
    expect(v.b.undo()).toBe(false);
    expect(v.book.saver.settledInk("first")).toBe(remote);
    expect(write).not.toHaveBeenCalled();
    v.close();
  });

  it.each(["pen down", "unsaved work on the blank page", "a page added to the list", "the server could not be read"])("a stroke is not taken while: %s", async (scenario) => {
    const remote = stored(list, added);
    const next: NotePages = scenario === "a page added to the list" ? { ...list, runs: [...list.runs, { id: "more", kind: "blank" }] } : list;
    const v = open(`not-${scenario}`, stored(list, original), scenario === "the server could not be read" ? null : { pages: encodeNotePages(next), ink: remote });
    if (scenario === "pen down") v.notebook.session.pointerDown();
    if (scenario === "unsaved work on the blank page") v.other.load(withStroke("mine"));
    const before = v.notebook.snapshot();
    sync(`not-${scenario}`, { note_ink: remote });
    await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(v.notebook.snapshot()).toBe(before);
    expect(v.a.serialize()).toEqual(original);
    expect(v.book.saver.settledInk(`not-${scenario}`)).toBe(stored(list, original));
    expect(v.book.isBehind(), scenario).toBe(scenario === "a page added to the list");
    v.close();
  });

  it("another device's page order reaches both panes with their engines and history, and the list is the new base", async () => {
    const moved: NotePages = { version: 1, runs: [blank, run] };
    const value = encodeNotePages(moved);
    const base = stored(list, original);
    const v = open("order", base, { pages: value, ink: base });
    v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 4, 0);
    // Not yet saved: nothing moves under the person's hand.
    sync("order", { note_pages: value });
    await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(v.notebook.snapshot().order).toEqual([key, "blank"]);
    v.a.undo();
    sync("order", { note_pages: value });
    await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(v.notebook.snapshot().order).toEqual(["blank", key]));
    expect(v.book.list!.value).toBe(value);
    expect(v.book.list!.snapshot().list).toEqual(moved);
    expect(v.notebook.session.engineOf(key)).toBe(v.a);
    expect(v.b.canRedo()).toBe(true);
    v.close();
  });

  it("a page order and strokes that come together reach both panes together, whichever delta carries which", async () => {
    const moved: NotePages = { version: 1, runs: [blank, run] };
    const value = encodeNotePages(moved);
    const base = stored(list, original);
    const remote = stored(moved, added);
    const v = open("pair", base, { pages: value, ink: remote });
    const states: unknown[] = [];
    const note = () => states.push([v.book.list!.value, v.notebook.snapshot().order, v.notebook.snapshot().pages[key]!.doc.strokes.length]);
    v.notebook.subscribe(note);
    v.book.list!.subscribe(note);
    const write = vi.mocked(saveInk).mockClear();
    sync("pair", { note_ink: remote });
    sync("pair", { note_pages: value });
    await vi.waitFor(() => expect(v.book.saver.settledInk("pair")).toBe(remote));
    expect(ids(v.a.serialize()).sort()).toEqual(["existing", "remote"]);
    expect(v.b.serialize()).toEqual(v.a.serialize());
    expect(v.notebook.snapshot().order).toEqual(["blank", key]);
    expect(v.book.list!.value).toBe(value);
    // Both stores changed before a render could see either, and the second delta only asked again.
    expect(v.read.mock.calls.length).toBeLessThanOrEqual(2);
    expect(states.length).toBeGreaterThan(0);
    expect(write).not.toHaveBeenCalled();
    v.close();
  });

  it("a delta that comes while the server is being asked makes one more ask, not a crowd", async () => {
    const base = stored(list, original);
    let answer!: (server: { pages: string | null; ink: string | null }) => void;
    const v = open("flight", base, new Promise((resolve) => { answer = resolve; }));
    for (let i = 0; i < 5; i++) sync("flight", { note_ink: stored(list, plus(original, `s${i}`)) });
    expect(v.read).toHaveBeenCalledTimes(1);
    answer({ pages: encodeNotePages(list), ink: base });
    await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(2));
    v.close();
  });

  // A book owed a read asks before it saves (the PDF may have been replaced). The drawing on its way was made without what
  // that read finds: taking it then would put an undone stroke back on screen and send the other device's one as deleted.
  it("a save that waits for the read keeps the strokes that read finds, and what it takes away stays away", async () => {
    const two = plus(original, "undone");
    const base = stored(list, two);
    let answer: { pages: string; ink: string } | null = null;
    const v = open("waiting", base, null);
    v.read.mockImplementation(async () => answer);
    // A delta nobody could read yet: the book stays owed.
    sync("waiting", { note_ink: stored(list, plus(two, "remote")) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const theirs = stored(list, plus(two, "remote"));
    for (const engine of [v.a, v.b]) engine.load(two);
    answer = { pages: encodeNotePages(list), ink: theirs };
    // The person takes one of their strokes back.
    v.a.load(original); v.b.load(original);
    const without = pagesToStore(v.notebook.edit((pages) => withPageDoc(pages, key, original))!, buildNoteBook(list, v.book.pages, { [file]: shape }));
    const write = vi.mocked(saveInk).mockClear().mockImplementation(async (_node, doc, from) => {
      const text = typeof doc === "string" ? doc : encodeInk(doc);
      const baseText = typeof from === "string" ? from : from ? encodeInk(from) : null;
      const merged = mergeInk(baseText, theirs, text).value;
      answer = { pages: encodeNotePages(list), ink: merged };
      return { status: "synced", sent: text, stored: merged };
    });
    v.book.save(noteDoc(without)!);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const result = await write.mock.results[0]!.value as { stored: string };
    const decodedResult = decodeInk(result.stored);
    const onServer = buildNoteBook(list, notePages(decodedResult.kind === "page" ? decodedResult.doc : null), { [file]: shape }).pages.pages[key]!.doc;
    expect(ids(onServer), "their stroke stays, the one taken back is gone").toEqual(["existing", "remote"]);
    await vi.waitFor(() => expect(ids(v.a.serialize()).sort()).toEqual(["existing", "remote"]));
    v.close();
  });

  it("the strokes kept at pen-up stay the waiting save's however long the read takes, and later ones keep their own row", async () => {
    vi.useFakeTimers();
    try {
      let answer!: (server: null) => void;
      const v = open("slow", stored(list, original), new Promise((resolve) => { answer = resolve; }));
      sync("slow", { note_ink: stored(list, added) });
      const write = vi.mocked(saveInk).mockClear().mockResolvedValue({ status: "rejected" });
      dropped.mockClear();
      v.book.saver.keepAdded("slow", withStroke("first"));
      v.book.save(noteDoc(notePages(null))!);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(dropped, "the kept copy is not let go while its save waits").not.toHaveBeenCalled();
      v.book.saver.keepAdded("slow", withStroke("second"));
      answer(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(JSON.stringify((write.mock.calls[0]![3] as unknown as { kept: { first: unknown } }).kept.first)).toContain('\\"first\\"');
      expect(JSON.stringify((write.mock.calls[0]![3] as unknown as { kept: { first: unknown } }).kept.first)).not.toContain("second");
      v.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["book closed", "version put back", "import began", "workspace left", "pen down"])("a late answer is ignored after: %s", async (scenario) => {
    let answer!: (server: { pages: string | null; ink: string | null }) => void;
    const base = stored(list, original);
    const v = open("late", base, new Promise((resolve) => { answer = resolve; }));
    const remote = stored(list, added);
    sync("late", { note_ink: remote });
    if (scenario === "book closed") v.watcher.release();
    if (scenario === "version put back") watchBook("late", 1, () => {});
    if (scenario === "import began") v.watcher.beginImport();
    if (scenario === "workspace left") await clearModuleState("workspace");
    if (scenario === "pen down") v.notebook.session.pointerDown();
    answer({ pages: encodeNotePages(list), ink: remote });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(v.a.serialize()).toEqual(original);
    expect(v.book.saver.settledInk("late")).toBe(base);
    v.close();
  });

  it("a page list that sends the pages to another PDF stops the strokes from reaching it, and keeps what is drawn meanwhile", async () => {
    const swapped: NotePages = { version: 1, runs: [{ ...run, file: "/api/media/other.pdf" }, blank] };
    const base = stored(list, original);
    const v = open("swap", base, { pages: encodeNotePages(swapped), ink: base });
    v.notebook.session.pointerDown();
    sync("swap", { note_pages: encodeNotePages(swapped) });
    await vi.waitFor(() => expect(v.book.list!.replacedPdf()).toBe(true));
    // The pen that was down may finish: the pane is not locked until it lifts and its drawing has been written.
    expect(v.book.list!.locked()).toBe(false);
    v.notebook.session.pointerUp();
    expect(v.book.list!.locked()).toBe(true);
    expect(v.watcher.beginImport()).toBeUndefined();
    v.book.list!.write({ version: 1, runs: [blank] });
    expect(v.book.list!.snapshot().list).toEqual(list);
    v.close();
  });

  describe("a read that could not be made keeps the book owed until the next chance", () => {
    const swapped: NotePages = { version: 1, runs: [{ ...run, file: "/api/media/other.pdf" }, blank] };
    const replaced = { pages: encodeNotePages(swapped), ink: stored(swapped, original) };
    const firstUnreadable = (v: ReturnType<typeof open>, then = replaced) => v.read.mockReset().mockResolvedValueOnce(null).mockResolvedValue(then);

    it.each(["the next delta", "the connection coming back", "a save's answer"])("is asked again at %s, and a replaced PDF is found", async (chance) => {
      const id = `owed-${chance}`;
      const base = stored(list, original);
      const v = open(id, base, null);
      firstUnreadable(v);
      sync(id, { note_pages: replaced.pages });
      await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(v.book.list!.replacedPdf()).toBe(false);
      if (chance === "the next delta") sync(id, { note_ink: base });
      else if (chance === "the connection coming back") window.dispatchEvent(new Event("online"));
      else {
        v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
        const mine = noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!;
        const theirs = stored(list, plus(original, "remote"));
        vi.mocked(saveInk).mockClear().mockResolvedValueOnce({ status: "synced", sent: encodeInk(mine), stored: mergeInk(base, theirs, encodeInk(mine)).value });
        v.book.saver.save(id, mine);
      }
      await vi.waitFor(() => expect(v.book.list!.replacedPdf()).toBe(true));
      expect(v.read).toHaveBeenCalledTimes(2);
      v.close();
    });

    it("a save made while it is owed asks first: strokes drawn after the PDF was replaced go to recovery, not to the new file", async () => {
      const base = stored(list, original);
      const v = open("owed-save", base, null);
      firstUnreadable(v);
      const keep = vi.spyOn(recovery, "preserveDirectRejection").mockResolvedValue();
      vi.mocked(saveInk).mockClear();
      sync("owed-save", { note_pages: replaced.pages });
      await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
      v.book.save(noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!);
      await vi.waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
      expect(saveInk).not.toHaveBeenCalled();
      v.close();
    });

    it("a save that cannot be checked (offline) goes on as it always did, and the book stays owed", async () => {
      const base = stored(list, original);
      const v = open("owed-offline", base, null);
      v.read.mockReset().mockResolvedValue(null);
      sync("owed-offline", { note_pages: replaced.pages });
      await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.mocked(saveInk).mockClear().mockResolvedValue({ status: "queued", later: new Promise(() => {}) });
      v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
      v.book.save(noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!);
      await vi.waitFor(() => expect(saveInk).toHaveBeenCalledTimes(1));
      expect(v.read).toHaveBeenCalledTimes(2);
      v.read.mockResolvedValue(replaced);
      sync("owed-offline", { note_pages: replaced.pages });
      await vi.waitFor(() => expect(v.book.list!.replacedPdf()).toBe(true));
      v.close();
    });
  });

  it("a book the server holds something else of is read once, not again with every save; a replaced PDF is still found by the next delta", async () => {
    const more: NotePages = { ...list, runs: [...list.runs, { id: "more", kind: "blank" }] };
    const swapped: NotePages = { version: 1, runs: [{ ...run, file: "/api/media/other.pdf" }, blank] };
    const base = stored(list, original);
    const v = open("behind-once", base, { pages: encodeNotePages(more), ink: base });
    vi.mocked(saveInk).mockClear().mockResolvedValue({ status: "queued", later: new Promise(() => {}) });
    sync("behind-once", { note_pages: encodeNotePages(more) });
    await vi.waitFor(() => expect(v.book.isBehind()).toBe(true));
    for (let i = 0; i < 3; i++) {
      v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
      v.book.save(noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(saveInk).toHaveBeenCalledTimes(3);
    expect(v.read).toHaveBeenCalledTimes(1);
    v.read.mockResolvedValue({ pages: encodeNotePages(swapped), ink: base });
    sync("behind-once", { note_pages: encodeNotePages(swapped) });
    await vi.waitFor(() => expect(v.book.list!.replacedPdf()).toBe(true));
    v.close();
  });

  it("a save goes out even when asking the server first fails", async () => {
    const base = stored(list, original);
    const v = open("ask-fails", base, null);
    v.read.mockReset().mockResolvedValueOnce(null).mockRejectedValue(new Error("boom"));
    sync("ask-fails", { note_pages: encodeNotePages(list) });
    await vi.waitFor(() => expect(v.read).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    vi.mocked(saveInk).mockClear().mockResolvedValue({ status: "queued", later: new Promise(() => {}) });
    v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
    v.book.save(noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!);
    await vi.waitFor(() => expect(saveInk).toHaveBeenCalledTimes(1));
    v.close();
  });

  it("a save's answer holding another device's stroke shows nothing until the list and strokes are read, and not at all when that read says the PDF was replaced", async () => {
    const swapped: NotePages = { version: 1, runs: [{ ...run, file: "/api/media/other.pdf" }, blank] };
    const base = stored(list, original);
    const v = open("answer-replaced", base, { pages: encodeNotePages(swapped), ink: base });
    v.a.moveItems({ strokeIds: ["existing"], shapeIds: [] }, 3, 0);
    const mine = noteDoc(pagesToStore(v.notebook.edit((pages) => v.notebook.session.apply(pages))!, buildNoteBook(list, v.book.pages, { [file]: shape })))!;
    const merged = mergeInk(base, stored(list, plus(original, "remote")), encodeInk(mine)).value;
    vi.mocked(saveInk).mockClear().mockResolvedValueOnce({ status: "synced", sent: encodeInk(mine), stored: merged });
    v.book.saver.save("answer-replaced", mine);
    await vi.waitFor(() => expect(v.book.list!.replacedPdf()).toBe(true));
    expect(ids(v.a.serialize())).not.toContain("remote");
    v.close();
  });

  it("a page order that only moves the pages is not taken for a replaced PDF, and a split run with a new id is", () => {
    const book = new OpenBook("kinds", notePages(null), null, list, encodeNotePages(list));
    const reversed: NotePages = { version: 1, runs: [blank, run] };
    expect(book.list!.replacedBy(reversed)).toBe(false);
    expect(book.list!.replacedBy({ version: 1, runs: [{ ...run, file: "/api/media/other.pdf" }, blank] })).toBe(true);
    expect(book.list!.replacedBy({ version: 1, runs: [{ ...run, id: "tail", keyPrefix: "r1", file: "/api/media/other.pdf" }, blank] })).toBe(true);
    expect(book.list!.replacedBy({ version: 1, runs: [{ ...run, id: "tail", keyPrefix: "new", file: "/api/media/other.pdf" }, blank] })).toBe(false);
    expect(decodeNotePages(encodeNotePages(reversed))).toEqual({ ok: true, pages: reversed });
  });
});

describe("leaving a workspace", () => {
  it("forgets the listeners of its notes and the books it had open", async () => {
    const heard = vi.fn();
    onRemoteNoteInk("shared-id", heard);
    const watcher = watchBook("shared-id", 0, () => {});
    const open = watcher.join(() => new OpenBook("shared-id", notePages(null), null, null, ""));
    sync("shared-id", { note_ink: encodeInk(withStroke("x")) });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await clearModuleState("workspace")).toEqual([]);
    sync("shared-id", { note_ink: encodeInk(withStroke("y")) });
    expect(heard).toHaveBeenCalledTimes(1);
    // The next workspace's note of the same id meets a book of its own.
    const next = watchBook("shared-id", 0, () => {});
    expect(next.join(() => new OpenBook("shared-id", notePages(null), null, null, ""))).not.toBe(open);
    next.release();
  });
});
