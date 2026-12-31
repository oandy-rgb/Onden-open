// The app's board writer as the boot knows it: a door with no board code behind it. The writer itself (lib/boardWriter.ts:
// canvasWriter.ts over the live store) loads with the screens that move cards, which import it, so what saves a card is on
// the page before a card can be touched. Whoever asks earlier (opening a board, a new board) loads it, in the order asked.
import { registerModuleState } from "../moduleState";
import type { makeCanvasWriter } from "./canvasWriter";

type BoardWriter = ReturnType<typeof makeCanvasWriter>;

let writer: BoardWriter | null = null;
let loading: Promise<BoardWriter> | null = null;
/** Calls still waiting for the writer; a later call waits behind them, even when a screen brought the writer meanwhile. */
let waiting = 0;
// `writer` stays: it is the module itself, which the page evaluates once, so forgetting it could not load it again.
registerModuleState({ name: "boardWriterDoor", scope: "page", clear: () => { loading = null; } });

/** lib/boardWriter.ts hands itself over as it loads, whoever imported it. */
export function connectBoardWriter(loaded: BoardWriter): void {
  writer = loaded;
}

/** Fetches the board writer (lib/offlineWarmup, so a first board also opens offline). A failed fetch is tried again. */
export function loadBoardWriter(): Promise<BoardWriter> {
  if (!loading) {
    loading = import("../boardWriter").then((m) => m.boardWriter);
    loading.catch(() => { loading = null; });
  }
  return loading;
}

/** Runs now when the writer is here, so a board closes and opens in the same turn as before. */
function onWriter<T>(run: (w: BoardWriter) => Promise<T>): Promise<T> {
  if (writer && waiting === 0) return run(writer);
  waiting++;
  return loadBoardWriter().then((loaded) => { waiting--; return run(loaded); }, (error) => { waiting--; throw error; });
}

/** With no writer and none on the way, no board is open or selected: closing it or reading it again has nothing to do. */
const onOpenBoard = (run: (w: BoardWriter) => Promise<void>): Promise<void> => writer || loading ? onWriter(run) : Promise.resolve();

/** Only the board's own screens call these, and they import the writer. */
function loadedWriter(): BoardWriter {
  if (!writer) throw new Error("The board writer loads with the board screens: import lib/boardWriter.");
  return writer;
}

export function canvasWriterFor(): BoardWriter {
  return {
    // Opening an ordinary note closes the board, so this must not need the board's code.
    select: (id) => id === null ? onOpenBoard((w) => w.select(id)) : onWriter((w) => w.select(id)),
    create: (...args) => onWriter((w) => w.create(...args)),
    place: (...args) => onWriter((w) => w.place(...args)),
    save: (...args) => onWriter((w) => w.save(...args)),
    updateCard: (...args) => onWriter((w) => w.updateCard(...args)),
    layoutOf: (...args) => onWriter((w) => w.layoutOf(...args)),
    setListed: (...args) => onWriter((w) => w.setListed(...args)),
    // The offline copies of boards deleted elsewhere go whether or not a board was opened.
    pruneMirror: (...args) => onWriter((w) => w.pruneMirror(...args)),
    refreshOpenCanvas: () => onOpenBoard((w) => w.refreshOpenCanvas()),
    observeBoard: (...args) => loadedWriter().observeBoard(...args),
    boardSnapshot: (id) => loadedWriter().boardSnapshot(id),
    followList: (ids) => loadedWriter().followList(ids),
    reconcileTagBoard: (...args) => loadedWriter().reconcileTagBoard(...args),
  };
}
