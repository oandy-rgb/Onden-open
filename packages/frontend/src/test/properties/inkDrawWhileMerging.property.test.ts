// 手寫：別台的筆跡合併進畫面的前後下筆。兩個畫面（同一則筆記的兩個窗格）共用一本 InkNotebook，筆是真的 InkEngine
// （用指標事件下筆、移動、抬筆；沒有頁面清單的本子，有 PDF 頁的本子在 inkRemoteStrokes.test.ts），存檔走真的 InkSaver；伺服器用真的 mergeInk，回應何時到、同步何時到、這台是否離線都隨機。
// 不變條件：全部送完之後，這台與另一台畫的每一筆都在伺服器上，也都在畫面上。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { decodeInk, encodeInk, mergeInk, noteDoc, notePages } from "@onden/markdown/ink";
import { InkEngine } from "../../lib/ink";
import { OpenBook, watchBook } from "../../modules/handwriting/openBook";
import { announceDrawingChangesOf } from "../../lib/drawingChanges";
import { clearModuleState } from "../../lib/moduleState";
import { saveInk } from "../../lib/data/inkWriter";
import type { InkSaveResult } from "../../lib/data";

vi.mock("../../lib/data/inkWriter", async (original) => ({
  ...await original<typeof import("../../lib/data/inkWriter")>(),
  saveInk: vi.fn(),
  keepUnsentInk: () => ({ kept: null, written: Promise.resolve(true) }),
}));

type Side = "a" | "b";
type Op =
  | { op: "down" | "move" | "up"; side: Side }
  | { op: "pause" | "deliver" | "offline" | "online" | "theirs" }
  | { op: "sync"; back: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constantFrom("down" as const, "up" as const), side: fc.constantFrom<Side>("a", "b") }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("move" as const), side: fc.constantFrom<Side>("a", "b") }) },
  { weight: 5, arbitrary: fc.record({ op: fc.constantFrom("pause" as const, "deliver" as const) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constantFrom("offline" as const, "online" as const, "theirs" as const) }) },
  // `back`: a delta can carry what the server held before (it was read before later saves).
  { weight: 3, arbitrary: fc.record({ op: fc.constant("sync" as const), back: fc.oneof(fc.constant(0), fc.nat(3)) }) },
);

const strokesOf = (text: string): string[] => {
  const decoded = decodeInk(text);
  return decoded.kind === "page" ? decoded.doc.strokes.map((s) => s.id) : [];
};
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); clearModuleState("workspace"); });

let runs = 0;
async function run(ops: Op[]): Promise<number> {
  const node = `draw-${++runs}`;
  let server = "";
  const history: string[] = [""];
  let offline = false;
  /** Saves on their way, in the order they were made. */
  const wire: Array<() => void> = [];
  vi.mocked(saveInk).mockReset().mockImplementation((_node, doc, base) => {
    const value = typeof doc === "string" ? doc : encodeInk(doc);
    const baseText = base === undefined ? undefined : base === null ? "" : typeof base === "string" ? base : encodeInk(base);
    let answer!: (result: Extract<InkSaveResult, { status: "synced" }>) => void;
    const answered = new Promise<Extract<InkSaveResult, { status: "synced" }>>((resolve) => { answer = resolve; });
    wire.push(() => {
      server = baseText === undefined || server === "" || server === baseText || server === value ? value : mergeInk(baseText, server, value).value;
      history.push(server);
      answer({ status: "synced", stored: server, sent: value });
    });
    return offline ? Promise.resolve({ status: "queued", later: answered }) : answered;
  });

  const watcher = watchBook(node, 0, () => {});
  const book = watcher.join(() => new OpenBook(node, notePages(null), null, null, ""));
  const notebook = book.layOut(book.pages);
  const { session } = notebook;
  // The wiring of modules/handwriting/HandwritingPane: the whole book saved at the settle, the new strokes kept at pen-up.
  notebook.listen(
    () => {
      const next = notebook.edit((pages) => session.apply(pages));
      const doc = next && noteDoc(next);
      if (doc) book.save(doc);
    },
    () => {},
    (only) => { const doc = noteDoc(only); if (doc) book.saver.keepAdded(node, doc); },
  );
  // The wiring of pagebook/PageInkSurface.
  const surface = () => {
    const engine = new InkEngine({
      committedRenderer: { kind: "canvas2d", commitStrokes() {}, setView() {}, resize() {}, destroy() {} },
      wetCanvas: document.createElement("canvas"),
      manageCanvasSize: false,
      onChange: () => session.strokesChanged(),
      onAdded: (added) => session.added("page", added),
      changeDebounceMs: 1000,
    });
    engine.load(notebook.snapshot().pages.page!.doc);
    const host = document.createElement("div");
    engine.addPointerHandlers(host);
    session.attach("page", engine, 1.4);
    return { engine, host };
  };
  const surfaces = { a: surface(), b: surface() };
  let held: Side | null = null;
  let x = 10;
  const drawn: string[] = [];
  const pointer = (side: Side, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerType: "mouse", pointerId: 1, clientX: (x += 3) % 300, clientY: 20, button: 0, buttons: type === "pointerup" ? 0 : 1, pressure: 0.5 });
    surfaces[side].host.dispatchEvent(event);
  };
  const lift = () => {
    if (!held) return;
    pointer(held, "pointerup");
    // Every surface of the page listens for the release on the window.
    session.pointerUp();
    session.pointerUp();
    held = null;
    drawn.push(surfaces.a.engine.serialize().strokes.at(-1)!.id);
  };
  let n = 0;
  const theirs = () => {
    const decoded = decodeInk(server);
    const doc = decoded.kind === "page" ? decoded.doc : { version: 1 as const, strokes: [], erased: {}, page: { width: 1000 } };
    const id = `theirs-${++n}`;
    server = encodeInk({ ...doc, strokes: [...doc.strokes, { id, toolId: "pen", color: "#000", size: 4, points: [[n, 1], [n + 5, 9]] }] });
    history.push(server);
    drawn.push(id);
  };
  const sync = async (back: number) => {
    const text = history[Math.max(0, history.length - 1 - back)]!;
    if (!offline && text) announceDrawingChangesOf({ attributes: { upsert: [{ node_id: node, key: "note_ink", value: text }] } });
    await settle();
  };
  /** The queue sends in order; nothing arrives while this device is offline. */
  const deliver = async () => { if (!offline) wire.shift()?.(); await settle(); };

  for (const step of ops) {
    if (step.op === "down" && !held) { held = step.side; pointer(held, "pointerdown"); session.pointerDown(); session.touched("page"); }
    else if (step.op === "move" && held) pointer(held, "pointermove");
    else if (step.op === "up") lift();
    else if (step.op === "pause") { await vi.advanceTimersByTimeAsync(1100); await settle(); }
    else if (step.op === "deliver") await deliver();
    else if (step.op === "offline") offline = true;
    else if (step.op === "online") offline = false;
    else if (step.op === "theirs") theirs();
    else if (step.op === "sync") await sync(step.back);
  }

  offline = false;
  lift();
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(1100);
    while (wire.length) await deliver();
    await sync(0);
  }
  const sorted = (list: string[]) => [...list].sort();
  expect(sorted(strokesOf(server)), "the server").toEqual(sorted(drawn));
  expect(sorted(surfaces.a.engine.serialize().strokes.map((s) => s.id)), "the screen").toEqual(sorted(drawn));
  expect(sorted(surfaces.b.engine.serialize().strokes.map((s) => s.id)), "the other pane").toEqual(sorted(drawn));

  watcher.release();
  surfaces.a.engine.destroy();
  surfaces.b.engine.destroy();
  return drawn.length;
}

describe("手寫：合併進畫面的前後下筆，沒有一筆不見", () => {
  it("隨機的下筆、抬筆、送出、同步與離線順序", async () => {
    await fc.assert(fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops) => { await run(ops); }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  }, Math.max(30_000, PROPS_RUNS * 200));

  // The order of the failing scan: drawn offline here and on the other device, merged, then one more stroke.
  it("離線各畫一筆、連上合併後馬上再畫一筆", async () => {
    const strokes = await run([
      { op: "offline" }, { op: "down", side: "a" }, { op: "up", side: "a" }, { op: "pause" }, { op: "theirs" },
      { op: "online" }, { op: "deliver" }, { op: "sync", back: 0 }, { op: "down", side: "b" }, { op: "up", side: "b" },
    ]);
    expect(strokes, "two here, one on the other device").toBe(3);
  });
});
