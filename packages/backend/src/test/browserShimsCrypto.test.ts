import { describe, expect, it } from "vitest";
import { createHash as nodeHash } from "node:crypto";
// @ts-expect-error — a plain .mjs shim the browser build swaps in for node:crypto (scripts/build-browser.mjs)
import { createHash, withBase64url } from "../../browser-shims/crypto.mjs";
// The npm `buffer` package, the stand-in for Node's Buffer inside the browser app's worker.
import { Buffer as BrowserBuffer } from "../../../../node_modules/buffer/index.js";

// Tokens (agentTokens.ts), invite links (actorInvites.ts) and the admin password (admin.ts) are
// randomBytes(n).toString("base64url"). The `buffer` package throws "Unknown encoding: base64url",
// so minting a token or an invite was a 500 in the browser app until the shim handled it.
describe("browser shim: crypto base64url", () => {
  it("the stand-in Buffer alone does not know base64url", () => {
    expect(() => BrowserBuffer.from([251, 255, 254]).toString("base64url")).toThrow(/Unknown encoding/);
  });
  it("withBase64url turns it into URL-safe base64 without padding, like Node", () => {
    const bytes = [251, 255, 254, 1, 2];
    expect(withBase64url(BrowserBuffer.from(bytes)).toString("base64url")).toBe(Buffer.from(bytes).toString("base64url"));
    expect(withBase64url(BrowserBuffer.from(bytes)).toString("base64url")).not.toMatch(/[+/=]/);
  });
  it("other encodings are untouched", () => {
    expect(withBase64url(BrowserBuffer.from("onden")).toString("hex")).toBe(Buffer.from("onden").toString("hex"));
    expect(withBase64url(BrowserBuffer.from("onden")).toString()).toBe("onden");
  });
});

// A backup hashes every file as it is written and again when it is uploaded (services/zip.ts, backupFile.ts verify), a
// chunk at a time: a stand-in that kept the chunks until digest() would hold a whole video in the worker's memory.
describe("browser shim: createHash is incremental", () => {
  it("has taken a chunk's bytes when update() returns, and keeps no reference to it", () => {
    for (const alg of ["sha256", "sha1"]) {
      const chunk = new Uint8Array(200_000).fill(7);
      const hash = createHash(alg).update(chunk).update("筆記").update("6869", "hex");
      chunk.fill(0); // the reader's buffer is reused
      expect(hash.digest("hex"), alg).toBe(nodeHash(alg).update(new Uint8Array(200_000).fill(7)).update("筆記").update("6869", "hex").digest("hex"));
    }
  });
});
