import { describe, expect, it } from "vitest";
import { hubSyncSentence } from "../lib/peerStatus";

const synced = { standing: "synced", lastSyncAt: new Date().toISOString(), refusal: null, nextTryAt: null, stuckOn: null, unsent: 0, waitUntil: null } as const;

describe("peer media status", () => {
  it("keeps an attachment gap visible after the note exchange succeeds", () => {
    const sentence = hubSyncSentence({ ...synced, mediaPending: 2 });
    expect(sentence).toContain("Synced");
    expect(sentence).toContain("2");
    expect(sentence).toContain("tried again");
  });

  it("says a differing attachment was changed on neither side, and that trying again does not help", () => {
    const sentence = hubSyncSentence({ ...synced, mediaDiffering: 1 });
    expect(sentence).toContain("Neither copy was changed");
    expect(sentence).not.toContain("tried again");
  });

  it("never says where a file is kept: a copy that failed may be one this device does not have", () => {
    for (const sync of [{ mediaPending: 3 }, { mediaDiffering: 3 }, { mediaError: "x" }]) {
      expect(hubSyncSentence({ ...synced, ...sync }).toLowerCase()).not.toMatch(/safe|kept|saved/);
    }
  });

  it("explains a failed round without calling the note exchange failed", () => {
    const sentence = hubSyncSentence({ ...synced, mediaError: "checksum" });
    expect(sentence).toContain("could not be checked");
    expect(sentence).toContain("Synced");
  });

  it("says a refusal of the attachments as it says it for the notes: someone else is in the workspace", () => {
    const note = hubSyncSentence({ ...synced, standing: "waiting", refusal: "peer_assumption_members" });
    expect(hubSyncSentence({ ...synced, mediaError: "peer_assumption_members" })).toContain(note);
    expect(hubSyncSentence({ ...synced, mediaError: "peer_assumption_members" })).not.toContain("could not be checked");
  });

  it("adds nothing when every attachment is in place", () => {
    expect(hubSyncSentence({ ...synced, mediaPending: 0, mediaDiffering: 0, mediaError: null })).not.toContain("ttachments");
  });
});

describe("stamps ahead of the server's clock (the clock ran ahead, then was set right)", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  const waiting = { ...synced, standing: "waiting", refusal: "stamp_clock_ahead_own" } as const;
  const inMinutes = (n: number) => new Date(now + n * 60_000).toISOString();

  it("says how much longer and why, not to set a clock that is already right", () => {
    const sentence = hubSyncSentence({ ...waiting, waitUntil: inMinutes(50) }, now);
    expect(sentence).toContain("in 50 minutes");
    expect(sentence).toContain("was ahead");
    expect(sentence).not.toContain("Set this computer's time to automatic");
  });

  it("says that what is changed now waits too, and that the server's clock may differ", () => {
    const sentence = hubSyncSentence({ ...waiting, waitUntil: inMinutes(50) }, now);
    expect(sentence).toContain("any made since");
    expect(sentence).toContain("give or take a few minutes");
  });

  it("without a time (it has just passed by this clock), says why and that it goes on by itself", () => {
    const sentence = hubSyncSentence({ ...waiting, waitUntil: null }, now);
    expect(sentence).toContain("still in the future");
    expect(sentence).toContain("goes on by itself");
  });

  it("the server's changes being ahead is not said to be this computer's clock, and gets no countdown", () => {
    const sentence = hubSyncSentence({ ...waiting, refusal: "stamp_clock_ahead", waitUntil: null }, now);
    expect(sentence).toContain("still in the future");
    expect(sentence).not.toContain("This computer's clock was ahead");
  });

  it("a clock still wrong keeps saying to set it", () => {
    expect(hubSyncSentence({ ...waiting, refusal: "peer_clock_apart", waitUntil: null }, now)).toContain("Set this computer's time to automatic");
  });
});
