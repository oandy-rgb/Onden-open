// The answer a mocked saveInk gives by default: the server took the drawing as sent. A bare vi.fn() would answer
// `undefined`, which is no InkSaveResult (the surface saver reads its `status`).
import { encodeInk } from "@onden/markdown/ink";
import type { InkSaveBase, InkSaveResult } from "../../lib/data";

export async function savedAsSent(_nodeId: string, doc: InkSaveBase): Promise<InkSaveResult> {
  const text = typeof doc === "string" ? doc : encodeInk(doc);
  return { status: "synced", stored: text, sent: text };
}
