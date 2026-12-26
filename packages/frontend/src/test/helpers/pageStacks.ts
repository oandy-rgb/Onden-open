// The real ink engine (helpers/pageEngine) numbering its steps in a page's undo order (lib/editOrder) with the text boxes' and
// pictures', and keeping every clip pasted as it was placed.
import { vi } from "vitest";
import type { EditOrder } from "../../lib/editOrder";
import { placeInkClip, type InkClip, type InkDocument } from "../../lib/ink";
import { pageEngine } from "./pageEngine";

export function stackedEngine(order: EditOrder, newId: () => string, doc: Partial<InkDocument> = {}) {
  const engine = pageEngine(doc);
  engine.numberStepsIn(order);
  const pasted: Array<{ ink: InkClip; dx: number; dy: number }> = [];
  const paste = engine.pasteClip.bind(engine);
  vi.spyOn(engine, "pasteClip").mockImplementation((clip: InkClip, dx: number, dy: number) => {
    pasted.push({ ink: placeInkClip(clip, dx, dy, newId), dx, dy });
    return paste(clip, dx, dy);
  });
  return Object.assign(engine, { pasted });
}
