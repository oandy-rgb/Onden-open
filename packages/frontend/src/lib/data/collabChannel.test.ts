import { describe, expect, it } from "vitest";
import { ApiError } from "../api";
import { collabFailure, handBackFailure } from "./collabChannel";

// What the editor does with each refusal of the room (the caller of collabFailure): "behind" goes back to the ordinary save with the typing kept.
describe("collabFailure", () => {
  it("a batch the room cannot place, or will not read, sends the editor back to the ordinary save", () => {
    expect(collabFailure(new ApiError(409, JSON.stringify({ error: "collab_behind" })))).toBe("behind");
    expect(collabFailure(new ApiError(422, JSON.stringify({ error: "collab_too_large" })))).toBe("behind");
    // a body larger than the channel reads (a very large paste): the same, not "offline" (which would send it again and again)
    expect(collabFailure(new ApiError(413, JSON.stringify({ error: "collab_too_large" })))).toBe("behind");
  });
  it("no longer allowed to edit, the note gone, and a request that did not get through are told apart", () => {
    expect(collabFailure(new ApiError(403, JSON.stringify({ error: "read_only" })))).toBe("refused");
    expect(collabFailure(new ApiError(404, "note not found"))).toBe("gone");
    expect(collabFailure(new ApiError(401, ""))).toBe("gone");
    expect(collabFailure(new TypeError("Failed to fetch"))).toBe("offline");
    expect(collabFailure(new ApiError(500, ""))).toBe("offline");
  });
  it("a request the server will not read (400) is not taken for one that did not get through", () => {
    expect(collabFailure(new ApiError(400, JSON.stringify({ error: "invalid_body" })))).toBe("behind");
  });
});

// A hand-back has no time limit of its own: only a request that did not get through is waited for without end.
describe("handBackFailure", () => {
  it("a server that answered with an error it may get over is a busy room, not an absent one", () => {
    expect(handBackFailure(new ApiError(500, ""))).toBe("behind");
    expect(handBackFailure(new ApiError(429, ""))).toBe("behind");
    expect(handBackFailure(new ApiError(400, JSON.stringify({ error: "invalid_body" })))).toBe("behind");
  });
  it("no connection, or a gateway with the backend down, is waited for", () => {
    expect(handBackFailure(new TypeError("Failed to fetch"))).toBe("offline");
    expect(handBackFailure(new ApiError(502, ""))).toBe("offline");
    expect(handBackFailure(new ApiError(403, JSON.stringify({ error: "read_only" })))).toBe("refused");
  });
});
