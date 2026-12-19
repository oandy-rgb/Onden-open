import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { membershipBucketOf, membershipDigestOf } from "./syncProtocol";

// Fixed input → fixed output. The expected values were computed by the two
// copies this rule replaced (backend services/sync/membership.ts and frontend
// lib/data/membershipDigest.ts as they were), which agreed. A server and an
// app on different releases compare these digests, so they must never move.
const IDS = [
  "0a7c1e52-1111-4111-8111-000000000001", "0a01f3c4-2222-4222-8222-000000000002", "ff000000-3333-4333-8333-000000000003",
  "9b5d2e10-4444-4444-8444-000000000004", "0a7c1e52-1111-4111-8111-000000000000", "é-not-a-uuid", "Z",
];
const EXPECTED = {
  count: 7,
  digest: "ab306a44364e0c70408044e92496e42a5b3bde2e545f114f8c9bf55190ed15ec",
  buckets: { "0a": "12e29a2970603d18", "9b": "5b76870294c33c26", Z: "bbeebd879e1dff69", ff: "8d17faabb0dbc5e1", "é-": "a36710f1d2a4eaf9" },
};
const EMPTY = { count: 0, digest: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", buckets: {} };

const syncSha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const asyncSha256 = async (text: string) => syncSha256(text);

describe("membershipDigestOf: the readable set's digest", () => {
  it("gives the same digest and buckets as before, with a synchronous hash (the server)", () => {
    expect(membershipDigestOf(IDS, syncSha256)).toEqual(EXPECTED);
    expect(membershipDigestOf([], syncSha256)).toEqual(EMPTY);
  });

  it("gives the same digest and buckets as before, with an asynchronous hash (the app)", async () => {
    const pending = membershipDigestOf(IDS, asyncSha256);
    expect(pending).toBeInstanceOf(Promise);
    expect(await pending).toEqual(EXPECTED);
    expect(await membershipDigestOf([], asyncSha256)).toEqual(EMPTY);
  });

  it("does not depend on order, and counts a repeated id once", () => {
    expect(membershipDigestOf([...IDS].reverse().concat(IDS.slice(0, 3)), syncSha256)).toEqual(EXPECTED);
  });

  it("a bucket is the id's first two characters", () => {
    expect(membershipBucketOf("0a7c1e52-1111")).toBe("0a");
    expect(membershipBucketOf("Z")).toBe("Z");
  });
});
