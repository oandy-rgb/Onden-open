// The id of the note made from a calendar event is pinned by literals taken from the code BEFORE the namespace and the
// name moved into @onden/markdown (sharedContract.ts): a changed id would orphan every note already made from an event.
import { describe, expect, it } from "vitest";
import { EXTERNAL_EVENT_NOTE_NAMESPACE, externalEventNoteIdName } from "@onden/markdown/contract";
import { eventNoteId } from "./externalCalendars";

describe("eventNoteId", () => {
  it.each([
    ["evt-1", "e77d1e60-964d-5478-b6b9-26f202f114d6"],
    ["abc123@google.com", "86e2b43e-eed8-59fa-8009-3bd5a93b7ac7"],
    ["https://calendar.example/ev/42?x=1&y=é", "0139e954-297e-547b-8cf3-5b8dcd094d33"],
  ])("is the same id as before for %s", (id, expected) => {
    expect(eventNoteId({ id })).toBe(expected);
  });
  it("keeps its namespace and name text", () => {
    expect(EXTERNAL_EVENT_NOTE_NAMESPACE).toBe("7c1f2a9e-5b3d-4e8a-9c46-2d0b1a8f6e53");
    expect(externalEventNoteIdName("evt-1")).toBe("external-event:evt-1");
  });
});
