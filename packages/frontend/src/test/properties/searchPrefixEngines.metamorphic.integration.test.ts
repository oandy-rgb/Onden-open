// @vitest-environment jsdom
// The searchPrefix suite, part 3: MR-S3 and the differential of the two engines. About the suite: searchPrefix.metamorphic.integration.test.ts.

import { describe, expect, it } from "vitest";
import { TIMEOUT, MAX_RUNS, mixedSpelling, openDevice, closeDevice, browserDeviceForFile } from "../helpers/searchPrefixDevice";
import fc from "fast-check";
import { metamorphic } from "../../../../markdown/src/test/helpers/metamorphic.js";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import {
  prefixCases, fuzzyOnlyWithoutExact, spelled, type PrefixCase,
} from "../../../../markdown/src/test/helpers/searchMetamorphic.js";

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = /^postgres(ql)?:\/\/[^/]*\/[^/?]*_test(\?.*)?$/.test(DATABASE_URL ?? "") && /localhost|127\.0\.0\.1/.test(DATABASE_URL ?? "");
browserDeviceForFile(enabled);

describe.skipIf(!enabled)("the app's one search on a browser-version device", () => {
  it("MR-S3 routing: typo-tolerant rows appear only when there is no exact row", async () => {
    await metamorphic({
      name: "MR-S3 routing (d)", source: prefixCases(),
      setup: (input: PrefixCase) => openDevice(input.notes, { settled: true }), teardown: closeDevice,
      relation: (world, input) => fuzzyOnlyWithoutExact(world, input),
      minCompared: 1, skipShare: {}, maxRuns: MAX_RUNS,
    });
  }, TIMEOUT);

  // ── differential: the server's engine and this device's index ──

  // The device's index and the server's (portable) engine now answer the SAME exact set for every query: both read NFC and NFD as
  // one text, both find a term of any length as a substring. (Left out: a query that mixes both spellings, below.)
  it("the server's engine and this device's index answer the same exact set", async () => {
    let compared = 0;
    await fc.assert(fc.asyncProperty(prefixCases(), async (input) => {
      const device = await openDevice(input.notes, { settled: true });
      try {
        for (let length = 1; length <= input.fragment.length; length++) {
          const query = input.fragment.slice(0, length).join("");
          // The one difference left: this device's index also tries the query exactly as typed, so a query that itself mixes both
          // spellings (é decomposed next to ô precomposed) finds text written the same mixed way; the server reads the query in NFC and NFD only.
          if (mixedSpelling(query)) continue;
          const server = await device.serverEngine(query), local = await device.localEngine(query);
          compared++;
          expect(local, `differs for ${spelled(query)}: server [${server}] device [${local}] over ${JSON.stringify(input.notes.map((n) => [spelled(n.title), spelled(n.body)]))}`).toEqual(server);
        }
      } finally { closeDevice(device); }
    }), { seed: PROPS_SEED, numRuns: Math.min(PROPS_RUNS, MAX_RUNS) });
    process.stdout.write(`[differential] server vs device: ${compared} queries compared, none differed\n`);
    expect(compared).toBeGreaterThan(0);
  }, TIMEOUT);
});
