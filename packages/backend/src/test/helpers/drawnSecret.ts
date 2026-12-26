// For tests of values meant to be unguessable: the secret must BE bytes drawn from node:crypto's randomBytes, at least
// 128 bits of them. A counter, Math.random or a UUID does not pass, however long the string is.
// The test file records what is drawn first (this file imports no node:crypto, so the mock can load it):
//   vi.mock("node:crypto", async (original) => (await import("./helpers/drawnSecret.js")).spyRandomBytes(await original()));
import { expect } from "vitest";

const drawn: Buffer[] = [];

/** `real` node:crypto with every Buffer randomBytes returns kept for expectDrawnFromCsprng. */
export function spyRandomBytes<C extends { randomBytes: unknown }>(real: C): C {
  const randomBytes = real.randomBytes as (...args: unknown[]) => unknown;
  return {
    ...real,
    randomBytes: (...args: unknown[]) => {
      const out = randomBytes(...args);
      if (Buffer.isBuffer(out)) drawn.push(out);
      return out;
    },
  };
}

export function expectDrawnFromCsprng(secret: string, encoding: "base64url" | "hex", what: string): void {
  const found = drawn.some((bytes) => bytes.length >= 16 && secret.endsWith(bytes.toString(encoding)));
  expect(found, `${what} is at least 16 bytes of randomBytes`).toBe(true);
}
