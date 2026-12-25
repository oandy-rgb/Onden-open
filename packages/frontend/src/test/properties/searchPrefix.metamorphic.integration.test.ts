// @vitest-environment jsdom
// Metamorphic tests of the app's search ASSEMBLY — `searchNotes` (lib/data/noteSearch.ts, what reads.notes.search is) —
// and of this device's own index, on a browser-version device: the real client stack (localDb → sql.js worker, the
// page mirror in the app store, syncEngine) against the real backend on its portable engine (PGlite / ILIKE), which is
// what the browser version runs. The relations are the ones of the engine tests (backend
// searchPrefix.metamorphic.integration.test.ts; corpus and relations: @onden/markdown helpers/searchMetamorphic.ts):
//
//   MR-S1  a shorter query finds at least what the longer one found (every prefix, down to ONE grapheme)
//   MR-S2  a one-grapheme query's answer depends on what the text holds, not on the grapheme's class
//   MR-S3  typo-tolerant rows appear only when there is no exact row
//
// Each engine can be right while the assembly is wrong. Before the one-mechanism fix `searchNotes` sent a query under 2
// UTF-16 units to this device's copy (which holds bodies only once they have been fetched) and the backend route answered
// `[]` below 2; a prefix walk crossed that boundary, and so did a one-grapheme query that is two units long (a Han
// character of Extension B, an emoji). Now the server answers any text of one grapheme or more, and this device's index
// is only the offline fallback (which says its list may be incomplete while bodies are missing).
//
// Rows are tagged by where they came from, so only exact rows are compared: "fuzzy" is a row with `titleRanges` (only
// the typo-tolerant path sets it); a row is "server" when the wire carried a /api/nodes/search for the query and the
// reply held its id, otherwise "local".
//
// The device: a cold start on an empty browser profile (slim bootstrap, then the full bodies at the next idle slot,
// as the app does). "Settled" waits for that — the wire is answered and time advances until every body is in the
// local copy — and the world refuses to go on if a body is still missing (that would be a flaky test, not a finding).
// The "first paint" device is the same boot stopped right after the slim bootstrap, bodies not yet downloaded.
//
// Differential (an ordinary property, next to the metamorphic ones): the server's engine and this device's index
// answer the same exact set for the same query.
//
// Needs a database whose name ends in _test (PGlite or Postgres), as syncFaultSimulation.integration.property.test.ts;
// without it the file skips. The on-device engine on its own (no backend) is searchPrefixLocal.metamorphic.test.ts.
//
// The suite is three files over helpers/searchPrefixDevice.ts, so that they can run at once: this one (MR-S1 on the settled device
// and the fixed cases), searchPrefixClass (MR-S1 on the first-paint device, MR-S2) and searchPrefixEngines (MR-S3, the differential).

import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { SearchOfflineNotice } from "../../components/SearchOfflineNotice";
import { TIMEOUT, MAX_RUNS, MIXED, mixedSpelling, openDevice, closeDevice, walkFixedCorpus as walk, browserDeviceForFile } from "../helpers/searchPrefixDevice";
import { metamorphic } from "../../../../markdown/src/test/helpers/metamorphic.js";
import {
  prefixCases, shorterFindsAtLeastWhatLongerFound, newCoverage, describeCoverage, type PrefixCase,
} from "../../../../markdown/src/test/helpers/searchMetamorphic.js";

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = /^postgres(ql)?:\/\/[^/]*\/[^/?]*_test(\?.*)?$/.test(DATABASE_URL ?? "") && /localhost|127\.0\.0\.1/.test(DATABASE_URL ?? "");
browserDeviceForFile(enabled);

describe.skipIf(!enabled)("the app's one search on a browser-version device", () => {
  it("MR-S1 routing (searchNotes, settled device): a shorter query finds at least what the longer one found", async () => {
    const coverage = newCoverage();
    await metamorphic({
      name: "MR-S1 routing (d)", source: prefixCases(),
      setup: (input: PrefixCase) => openDevice(input.notes, { settled: true }), teardown: closeDevice,
      relation: (world, input) => shorterFindsAtLeastWhatLongerFound(world, input, { coverage, whyNothing: (fragment) => (mixedSpelling(fragment) ? MIXED : null) }),
      minCompared: 0.85, skipShare: { [MIXED]: 0.1, "the whole fragment found nothing": 0.03 }, maxRuns: MAX_RUNS,
    });
    process.stdout.write(`${describeCoverage(coverage)}\n`);
    expect(coverage.bodyOnlyExpected, "the runs must have asked one-grapheme queries that only a body match can answer").toBeGreaterThan(0);
  }, TIMEOUT);

  // ── fixed cases ──

  it("a Han character found only in a body is found by the one-character query once the device holds the bodies", async () => {
    await walk([{ title: "筆記", body: "日本書館" }, { title: "咖啡", body: "x" }], "日本書館", true);
  }, TIMEOUT);

  // The case the owner found on a device: painted, bodies not downloaded. Shrunk from the random walk (PROPS_SEED=20261023):
  // notes [{title:"筆",body:"ㄅㄅㄅ"},{title:"筆",body:""}], fragment ㄅㄅㄅ. It failed while a one-character query was answered by this
  // device's copy (titles only, no body yet); the server answers every length now, so the relation holds as stated.
  it("first paint: a one-character query finds a body-only note that the two-character query finds", async () => {
    await walk([{ title: "筆", body: "ㄅㄅㄅ" }, { title: "筆", body: "" }], "ㄅㄅㄅ", false);
  }, TIMEOUT);

  // Offline, the same device cannot find that note by its body: it says so instead of presenting an empty list as "nothing matches".
  it("first paint, offline: the device's copy may miss a body-only note, and the person is told the list may be incomplete", async () => {
    const device = await openDevice([{ title: "筆", body: "ㄅㄅㄅ" }, { title: "ㄅ記", body: "x" }], { settled: false });
    try {
      expect(await device.bodiesInMirror(), "a first-paint device holds no body yet").toBe(0);
      const online = await device.outcome("ㄅ");
      expect(online.offline).toBe(false);
      expect(online.rows.map((row) => row.index).sort()).toEqual([0, 1]);
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      const offline = await device.outcome("ㄅ");
      expect(offline.offline).toBe(true);
      expect(offline.rows.map((row) => row.index), "only the title is on this device").toEqual([1]);
      expect(offline.bodiesMayBeMissing).toBe(true);
      const { container } = render(createElement(SearchOfflineNotice, { outcome: { offline: offline.offline, fieldFilterSkipped: false, bodiesMayBeMissing: offline.bodiesMayBeMissing } }));
      expect(container.textContent).toContain("may be incomplete");
    } finally { vi.restoreAllMocks(); closeDevice(device); }
  }, TIMEOUT);

  it("the same corpus, first paint: a query of one grapheme and one of two both go to the server and find the body-only note", async () => {
    const notes = [{ title: "筆", body: "ㄅㄅㄅ" }];
    const device = await openDevice(notes, { settled: false });
    try {
      expect(await device.bodiesInMirror(), "a first-paint device holds no body yet").toBe(0);
      expect(await device.search("ㄅㄅ")).toEqual([{ index: 0, source: "server" }]);
      expect(await device.search("ㄅ"), "one character: the server too").toEqual([{ index: 0, source: "server" }]);
    } finally { closeDevice(device); }
  }, TIMEOUT);

  // The result limit is its own behaviour (the random corpora stay under it so it cannot truncate them): both doors cut at 30.
  it("more matches than the limit: one character and two both answer 30 (the server's cut)", async () => {
    const notes = Array.from({ length: 35 }, (_, at) => ({ title: `n${at}`, body: "筆記" }));
    const device = await openDevice(notes, { settled: true });
    try {
      expect((await device.search("筆")).length).toBe(30);
      expect((await device.search("筆記")).length).toBe(30);
    } finally { closeDevice(device); }
  }, TIMEOUT);
});
