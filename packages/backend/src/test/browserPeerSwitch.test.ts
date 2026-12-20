// Whether the browser version's worker is one of the owner's devices is settled FIRST in its boot (browser/peerNode.ts settlePeerSwitch), before the first open
// decides on the sample notes: a join offered here (services/joinOffers.ts, offered by routes/peer.ts while the switch is on) means no sample notes. A build with
// the switch on whose start is not allowed yet (services/peerAdmission.ts transportStartProblem) must then still make them: before this, the switch was turned off
// only after the sample notes were decided, and that copy never had them (found in review of transport batch 11). Since the gate pull request (2026-12-14) set
// PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, a build with the switch on is allowed to start; the order is still checked below.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setEnvironment } from "../config.js";
import { joinOfferedHere, offerJoinHere } from "../services/joinOffers.js";
import { PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, peerTransportOn, UNFINISHED_TRANSPORT_TEST } from "../services/peerAdmission.js";
import { PEER_TRANSPORT_OFF } from "../services/peerTransportSwitch.js";
import { settlePeerSwitch } from "../browser/peerNode.js";

// as routes/peer.ts does where a device's join screen is mounted
offerJoinHere(peerTransportOn);

// back to what a build that says nothing has: unset counts as on since 2026-12-19, so the test of the off behaviour writes the off value itself
afterEach(() => setEnvironment({ ONDEN_PEER_TRANSPORT: "", [UNFINISHED_TRANSPORT_TEST.name]: "" }));

describe("the browser version's switch, settled before the sample notes", () => {
  it("on in the build, now that batches 1–6 are merged: on without the test variable, and a join is offered", () => {
    expect(PERMANENT_DELETE_BATCHES_1_TO_6_MERGED).toBe(true);
    setEnvironment({ ONDEN_PEER_TRANSPORT: "1" });
    expect(settlePeerSwitch({ temporary: false })).toBe(true);
    expect(peerTransportOn()).toBe(true);
    expect(joinOfferedHere()).toBe(true);
  });

  it("a build that says nothing is on (the default since 2026-12-19): a join is offered, so a first open makes no sample notes", () => {
    setEnvironment({ ONDEN_PEER_TRANSPORT: "" });
    expect(settlePeerSwitch({ temporary: false })).toBe(true);
    expect(joinOfferedHere()).toBe(true);
  });

  it("off in the build (scripts/build-browser.mjs bakes the off value): off, and no join is offered, so a first open makes the sample notes", () => {
    setEnvironment({ ONDEN_PEER_TRANSPORT: PEER_TRANSPORT_OFF });
    expect(settlePeerSwitch({ temporary: false })).toBe(false);
    expect(joinOfferedHere()).toBe(false);
  });

  it("allowed (the test build): on, and a join is offered", () => {
    setEnvironment({ ONDEN_PEER_TRANSPORT: "1", [UNFINISHED_TRANSPORT_TEST.name]: UNFINISHED_TRANSPORT_TEST.value });
    expect(settlePeerSwitch({ temporary: false })).toBe(true);
    expect(joinOfferedHere()).toBe(true);
  });

  it("a temporary session is never a device", () => {
    setEnvironment({ ONDEN_PEER_TRANSPORT: "1", [UNFINISHED_TRANSPORT_TEST.name]: UNFINISHED_TRANSPORT_TEST.value });
    expect(settlePeerSwitch({ temporary: true })).toBe(false);
    expect(peerTransportOn()).toBe(false);
    expect(joinOfferedHere()).toBe(false);
  });

  it("the worker settles it before it decides on the sample notes", () => {
    const worker = readFileSync(join(import.meta.dirname, "../browser/worker.ts"), "utf8");
    const settled = worker.indexOf("settlePeerSwitch({ temporary })");
    expect(settled).toBeGreaterThan(0);
    expect(settled).toBeLessThan(worker.indexOf("!joinOfferedHere()"));
  });
});
