// The real ink engine over throwaway canvases, for tests of what acts on a page's ink (jsdom paints nothing).
import { InkEngine, type InkDocument } from "../../lib/ink";

export function pageEngine(doc: Partial<InkDocument> = {}): InkEngine {
  const engine = new InkEngine({ committedCanvas: document.createElement("canvas"), wetCanvas: document.createElement("canvas"), manageCanvasSize: false });
  engine.load({ version: 1, strokes: [], erased: {}, page: { width: 1000 }, ...doc });
  return engine;
}
