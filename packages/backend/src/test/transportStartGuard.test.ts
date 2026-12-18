// The guard the permanent-delete redesign proposes for its batches (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §7, end): with the own-node
// transport switched on, the server does not start until batches 1–6 of the redesign are all merged (services/peerAdmission.ts transportStartProblem). The mark
// was set 2026-12-14 (the gate pull request; proposal §7); the refusal itself stays, checked with the mark passed in. No database.
import { describe, expect, it } from "vitest";
import { PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, transportStartProblem } from "../services/peerAdmission.js";

describe("the server does not start with the transport on before batches 1–6 of the permanent-delete redesign are merged", () => {
  it("the mark is set (2026-12-14, the gate pull request), so with the transport on this build starts; off, it starts", () => {
    // only the gate pull request flips the mark and this expectation with it; no other change may
    expect(PERMANENT_DELETE_BATCHES_1_TO_6_MERGED).toBe(true);
    expect(transportStartProblem(true, PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, false)).toBeNull();
    expect(transportStartProblem(false, PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, false)).toBeNull();
  });
  it("the defaults read the mark and the environment: in this test run (no two-process override set) the transport on starts", () => {
    expect(transportStartProblem(true)).toBeNull();
    expect(transportStartProblem(false)).toBeNull();
  });
  it("control: without the mark the transport on is refused, with the reason; the two-process test's own override starts it then", () => {
    expect(transportStartProblem(true, false, false)).toMatch(/ONDEN_PEER_TRANSPORT is on.*not all merged/);
    expect(transportStartProblem(false, false, false)).toBeNull();
    expect(transportStartProblem(true, false, true)).toBeNull();
  });
});
