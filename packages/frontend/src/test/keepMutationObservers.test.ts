import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

it("a MutationObserver nobody else holds still reports after a garbage collection", async () => {
  setFlagsFromString("--expose_gc");
  const collect = runInNewContext("gc") as () => void;
  const node = document.createElement("div");
  const seen = vi.fn();
  new MutationObserver(seen).observe(node, { attributes: true });
  // A WeakRef keeps its target until the end of the current job, so collect in a later one.
  for (let i = 0; i < 3; i++) { await new Promise((done) => setTimeout(done, 0)); collect(); }
  node.setAttribute("title", "x");
  await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
});
