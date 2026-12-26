// The strength of the server's secrets, by behaviour (docs/security/asvs-l2.json V11.2.3, V11.4.3, V11.5.1): the key that
// encrypts stored secrets is refused at any other length; what is meant to be unguessable is drawn from node:crypto's
// randomBytes; what is kept of a token is its SHA-256. Sign-in tickets and session credentials need a database and are
// checked in freshProof.integration.test.ts and participantSessions.integration.test.ts. No database here.
import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateTemporaryPassword } from "../admin.js";
import { resolveAuthSecret } from "../auth.js";
import { hashInviteToken, mintInviteToken } from "../services/actorInvites.js";
import { generateRawToken } from "../services/agentTokens.js";
import { freshTurn } from "../services/peerTurn.js";
import { sealSecret, secretKeyConfigured } from "../services/serverSecret.js";
import { sha256Hex } from "../utils.js";
import { expectDrawnFromCsprng } from "./helpers/drawnSecret.js";

vi.mock("node:crypto", async (original) => (await import("./helpers/drawnSecret.js")).spyRandomBytes(await original<typeof import("node:crypto")>()));

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("the server's secret key", () => {
  it("is refused at any length but 32 bytes, in hex and in base64: nothing is sealed with a shorter or longer one", () => {
    for (const length of [0, 16, 24, 31, 33, 64]) {
      for (const encoding of ["hex", "base64"] as const) {
        vi.stubEnv("ONDEN_SECRET_KEY", randomBytes(length).toString(encoding));
        expect(secretKeyConfigured(), `${length} bytes as ${encoding}`).toBe(false);
        expect(() => sealSecret("ai-credential", "row", "x"), `${length} bytes as ${encoding}`).toThrow(expect.objectContaining({ code: "secret_key_missing" }));
      }
    }
    for (const encoding of ["hex", "base64"] as const) {
      vi.stubEnv("ONDEN_SECRET_KEY", randomBytes(32).toString(encoding));
      expect(secretKeyConfigured(), `32 bytes as ${encoding}`).toBe(true);
    }
  });
});

describe("secrets that must not be guessable", () => {
  it("an access token, an invite link, an admin's temporary password, a device's turn code and the generated sign-in secret are each at least 128 bits from randomBytes", () => {
    // Math.random made useless: a secret leaning on it would repeat
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const written: string[] = [];
    const generators: Array<[string, "base64url" | "hex", () => string]> = [
      ["access token", "base64url", generateRawToken],
      ["invite link token", "base64url", () => mintInviteToken().token],
      ["temporary password", "base64url", generateTemporaryPassword],
      ["device turn code", "base64url", freshTurn],
      ["sign-in secret", "hex", () => resolveAuthSecret({ NODE_ENV: "production" }, { read: () => null, write: (_path, value) => { written.push(value); } }, "unused")],
    ];
    for (const [what, encoding, make] of generators) {
      const [first, second] = [make(), make()];
      expectDrawnFromCsprng(first, encoding, what);
      expectDrawnFromCsprng(second, encoding, what);
      expect(first, what).not.toBe(second);
    }
    expect(written).toHaveLength(2);
  });
});

describe("what is kept of a secret", () => {
  it("is its SHA-256: the published 'abc' value, and an invite link's stored hash", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const { token, hash } = mintInviteToken();
    expect(hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashInviteToken(token)).toBe(hash);
  });
});
