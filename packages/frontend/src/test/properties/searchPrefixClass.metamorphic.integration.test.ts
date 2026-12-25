// @vitest-environment jsdom
// The searchPrefix suite, part 2: MR-S1 on the first-paint device and MR-S2. About the suite: searchPrefix.metamorphic.integration.test.ts.

import { describe, expect, it } from "vitest";
import { TIMEOUT, MAX_RUNS, FIRST_PAINT_RUNS, MIXED, mixedSpelling, openDevice, closeDevice, browserDeviceForFile } from "../helpers/searchPrefixDevice";
import { metamorphic } from "../../../../markdown/src/test/helpers/metamorphic.js";
import {
  prefixCases, withSwap, shorterFindsAtLeastWhatLongerFound, oneGraphemeIgnoresItsClass, newCoverage, describeCoverage, MOSTLY_ONE_SPELLING, type PrefixCase,
} from "../../../../markdown/src/test/helpers/searchMetamorphic.js";

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = /^postgres(ql)?:\/\/[^/]*\/[^/?]*_test(\?.*)?$/.test(DATABASE_URL ?? "") && /localhost|127\.0\.0\.1/.test(DATABASE_URL ?? "");
browserDeviceForFile(enabled);

describe.skipIf(!enabled)("the app's one search on a browser-version device", () => {
  // The device the owner found the defect on: painted, bodies not downloaded. Online, every query (one grapheme included) is the
  // server's, so the relation holds with RANDOM corpora, not only the fixed case below.
  it("MR-S1 routing (searchNotes, first-paint device, bodies absent): a shorter query finds at least what the longer one found", async () => {
    const coverage = newCoverage();
    await metamorphic({
      name: "MR-S1 routing (d, first paint)", source: prefixCases(),
      setup: (input: PrefixCase) => openDevice(input.notes, { settled: false }), teardown: closeDevice,
      relation: (world, input) => shorterFindsAtLeastWhatLongerFound(world, input, { coverage, whyNothing: (fragment) => (mixedSpelling(fragment) ? MIXED : null) }),
      minCompared: 0.85, skipShare: { [MIXED]: 0.1, "the whole fragment found nothing": 0.03 }, maxRuns: FIRST_PAINT_RUNS,
    });
    process.stdout.write(`${describeCoverage(coverage)}\n`);
    expect(coverage.bodyOnlyExpected, "the runs must have asked one-grapheme queries that only a body match can answer").toBeGreaterThan(0);
    expect(coverage.bodyOnlyFound, "…and the server found those notes although this device holds no body").toBe(coverage.bodyOnlyExpected);
  }, TIMEOUT);

  it("MR-S2 routing (settled device): a one-grapheme query does not depend on the grapheme's class", async () => {
    await metamorphic({
      name: "MR-S2 routing (d)", source: prefixCases(MOSTLY_ONE_SPELLING),
      setup: (input: PrefixCase) => openDevice([...input.notes, ...withSwap(input.notes, input.fragment[0]!, input.swap)], { settled: true }), teardown: closeDevice,
      relation: (world, input) => oneGraphemeIgnoresItsClass(world, input),
      minCompared: 0.85, skipShare: { "the swap grapheme is already in the corpus": 0.02, "neither grapheme was found": 0.1 }, maxRuns: MAX_RUNS,
    });
  }, TIMEOUT);
});
