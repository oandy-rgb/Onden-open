// A run of the shared-note tests boots each tab with its own module registry (test/helpers/collabPages.ts), and the random
// runs do that thousands of times: a tab that stays reachable after its run is what made one file grow to gigabytes.
import v8 from "node:v8";
import vm from "node:vm";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { closeTabs, eachTestStartsClean, peopleOnNote } from "./helpers/collabPages";

eachTestStartsClean();

it("a finished run's tabs can be collected", async () => {
  const modules: WeakRef<object>[] = [];
  for (let run = 0; run < 8; run++) {
    const { pages } = await peopleOnNote("ann", "bo");
    pages[0]!.type("‹a›", 0);
    await vi.advanceTimersByTimeAsync(3000);
    for (const page of pages) modules.push(new WeakRef((page as unknown as { m: { store: object } }).m.store));
    await closeTabs();
  }
  vi.useRealTimers(); // the fake clock holds what the runs left scheduled, and the collection needs real turns
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  for (let turn = 0; turn < 3; turn++) { await nextTurn(); gc(); }
  // a few stay: the shared window keeps what the last tab handed it (a stubbed fetch, a scratch range)
  expect(modules.filter((ref) => ref.deref() !== undefined).length).toBeLessThanOrEqual(4);
});
