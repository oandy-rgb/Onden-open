// The right shape: every test builds its own state, so any order passes. The self-test uses it to show the script does not
// fail good files, and as the second file when it checks MAX_FILES.
import { describe, expect, it } from "vitest";

describe("order independent", () => {
  for (let n = 0; n < 8; n++) {
    it(`own state ${n}`, () => {
      const own = { n };
      expect(own.n).toBe(n);
    });
  }
});
