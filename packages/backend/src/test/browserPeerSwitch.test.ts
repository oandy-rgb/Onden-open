// Whether the browser version's worker is one of the owner's devices is settled FIRST in its boot (browser/peerNode.ts settlePeerSwitch), before the first open
// decides on the sample notes: a join offered here (services/joinOffers.ts, offered by routes/peer.ts while the switch is on) means no sample notes. A build with
// the switch on whose start is not allowed yet (services/peerAdmission.ts transportStartProblem) must then still make them: before this, the switch was turned off
// only after the sample notes were decided, and that copy never had them (found in review of transport batch 11).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setEnvironment } from "../config.js";
import { joinOfferedHere, offerJoinHere } from "../services/joinOffers.js";
import { peerTransportOn, UNFINISHED_TRANSPORT_TEST } from "../services/peerAdmission.js";
import { settlePeerSwitch } from "../browser/peerNode.js";

// as routes/peer.ts does where a device's join screen is mounted
offerJoinHere(peerTransportOn);

afterEach(() => setEnvironment({ ONDEN_PEER_TRANSPORT: "", [UNFINISHED_TRANSPORT_TEST.name]: "" }));

describe("the browser version's switch, settled before the sample notes", () => {
  it("on in the build but not allowed to start yet: off, and no join is offered, so a first open makes the sample notes", () => {
    setEnvironment({ ONDEN_PEER_TRANSPORT: "1" });
    expect(joinOfferedHere(), "what the sample notes saw before the switch was settled first").toBe(true);
    expect(settlePeerSwitch({ temporary: false })).toBe(false);
    expect(peerTransportOn()).toBe(false);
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
    expect(joinOfferedHere()).toBe(false);
  });

  it("the worker settles it before it decides on the sample notes", () => {
    const worker = readFileSync(join(import.meta.dirname, "../browser/worker.ts"), "utf8");
    const settled = worker.indexOf("settlePeerSwitch({ temporary })");
    expect(settled).toBeGreaterThan(0);
    expect(settled).toBeLessThan(worker.indexOf("!joinOfferedHere()"));
  });
});
