// A test file that is WRONG on purpose: each test needs the one before it to have run (one shared counter), so any
// shuffled order but the written one fails. scripts/repeat-changed-selftest.sh copies it into a package as a *.test.ts and
// shows that scripts/repeat-changed-tests.sh turns red. It lives here, not in a package, so no suite collects it.
import { describe, expect, it } from "vitest";

describe("order dependent on purpose", () => {
  let step = 0;
  for (let n = 0; n < 8; n++) {
    it(`step ${n}`, () => {
      expect(step).toBe(n);
      step = n + 1;
    });
  }
});
