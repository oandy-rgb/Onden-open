// The client computes the id of an offline RSS save the way the server would (derivedIdName.rssSavedNote, backend
// services/derivedIds.ts). The literal is the same one packages/backend/src/test/rssSavedNoteId.test.ts holds.
import { describe, expect, it } from "vitest";
import { DERIVED_ID_NAMESPACE, derivedIdName } from "@onden/markdown";
import { nameBasedUUID } from "../../lib/uuid";

describe("id of an offline RSS save", () => {
  it("is the id the server derives for the same space, feed and article", () => {
    expect(nameBasedUUID(DERIVED_ID_NAMESPACE, derivedIdName.rssSavedNote("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "tag:example.com,2026:post/1")))
      .toBe("a67f287f-f234-525a-b400-046e0356adfa");
  });
});
