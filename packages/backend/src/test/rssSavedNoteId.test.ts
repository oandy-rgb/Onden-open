// The id of a saved RSS article's note is computed from the space, the feed and the article (derivedIdName.rssSavedNote),
// so two devices of one person that save offline make the same note. The frontend computes it too
// (frontend/src/modules/rss/rssSavedNoteId.test.ts holds the same literal): a change here that moves the id on one side
// only would make the two disagree, and every offline save would then rely on the server's lookup alone.

import { describe, expect, it } from "vitest";
import { derivedIdName } from "@onden/markdown";
import { derivedId } from "../services/derivedIds.js";

describe("derived id of a saved article's note", () => {
  it("is the literal id the client computes", () => {
    expect(derivedId(derivedIdName.rssSavedNote("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "tag:example.com,2026:post/1")))
      .toBe("a67f287f-f234-525a-b400-046e0356adfa");
  });
  it("differs by space, feed and article", () => {
    const base = derivedId(derivedIdName.rssSavedNote("s1", "f1", "g1"));
    expect(new Set([base, derivedId(derivedIdName.rssSavedNote("s2", "f1", "g1")), derivedId(derivedIdName.rssSavedNote("s1", "f2", "g1")), derivedId(derivedIdName.rssSavedNote("s1", "f1", "g2"))]).size).toBe(4);
  });
});
