// The guard the permanent-delete redesign proposes for its batches (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §7, end): with the own-node
// transport switched on, the server does not start until batches 1–6 of the redesign are all merged (services/peerAdmission.ts transportStartProblem). No database.
import { describe, expect, it } from "vitest";
import { PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, transportStartProblem } from "../services/peerAdmission.js";

describe("the server does not start with the transport on before batches 1–6 of the permanent-delete redesign are merged", () => {
  it("today the mark is not set, so with the transport on this build refuses to start, with the reason; off, it starts", () => {
    // batch 6's pull request flips the mark and this expectation with it; no other change may
    expect(PERMANENT_DELETE_BATCHES_1_TO_6_MERGED).toBe(false);
    expect(transportStartProblem(true, PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, false)).toMatch(/ONDEN_PEER_TRANSPORT is on.*not all merged/);
    expect(transportStartProblem(false, PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, false)).toBeNull();
  });
  it("the defaults read the mark and the environment: in this test run (no two-process override set) the transport on is refused", () => {
    expect(transportStartProblem(true)).toMatch(/not all merged/);
    expect(transportStartProblem(false)).toBeNull();
  });
  it("control: once the mark is set it starts; the two-process test's own override starts it before then", () => {
    expect(transportStartProblem(true, true, false)).toBeNull();
    expect(transportStartProblem(true, false, true)).toBeNull();
  });
});
