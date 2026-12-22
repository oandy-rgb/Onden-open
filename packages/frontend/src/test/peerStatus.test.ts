import { describe, expect, it } from "vitest";
import { hubSyncSentence } from "../lib/peerStatus";

const synced = { standing: "synced", lastSyncAt: new Date().toISOString(), refusal: null, nextTryAt: null, stuckOn: null, unsent: 0 } as const;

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
