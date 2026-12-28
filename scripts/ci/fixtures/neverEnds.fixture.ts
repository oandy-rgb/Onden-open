// A test file that never finishes: its thread never comes back, so vitest's own test timeout cannot fire.
// scripts/repeat-changed-selftest.sh copies it into a package as a *.test.ts and shows that scripts/repeat-changed-tests.sh
// stops it at its time limit, turns red and names it. It lives here, not in a package, so no suite collects it.
import { it } from "vitest";

it("never ends", async () => {
  console.log("never-ends fixture: about to hang");
  await new Promise((resolve) => setTimeout(resolve, 500));
  for (;;) { /* holds the thread */ }
});
