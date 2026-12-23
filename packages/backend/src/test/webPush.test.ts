import { generateVAPIDKeys } from "web-push";
import { expect, it, vi } from "vitest";
import { pushPublicKey } from "../services/webPush.js";

it("recognises the installed Web Push library's key pair without contacting a push service", ({ onTestFinished }) => {
  const keys = generateVAPIDKeys();
  onTestFinished(() => { vi.unstubAllEnvs(); });
  vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:owner@example.test");
  expect(pushPublicKey()).toBe(keys.publicKey);
});
