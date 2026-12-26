import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { generateVAPIDKeys } from "web-push";
import { expect, it, vi } from "vitest";
import { defaultSender, pushConfigured, pushPublicKey } from "../services/webPush.js";

// The sender's own call to the push service is replaced: the request is built (and signed) as web-push would, and not sent.
const sent = vi.hoisted((): Array<{ headers: Record<string, unknown> }> => []);
vi.mock("web-push", async (original) => {
  const module = await original<typeof import("web-push") & { default?: typeof import("web-push") }>();
  const real = module.default ?? module;
  return {
    ...module,
    setVapidDetails: real.setVapidDetails,
    sendNotification: async (...args: Parameters<typeof real.generateRequestDetails>) => { sent.push(real.generateRequestDetails(...args)); },
  };
});

it("recognises the installed Web Push library's key pair without contacting a push service", ({ onTestFinished }) => {
  const keys = generateVAPIDKeys();
  onTestFinished(() => { vi.unstubAllEnvs(); });
  vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:owner@example.test");
  expect(pushPublicKey()).toBe(keys.publicKey);
});

const withKeys = (publicKey: string, privateKey: string, onTestFinished: (fn: () => void) => void) => {
  onTestFinished(() => { vi.unstubAllEnvs(); });
  vi.stubEnv("VAPID_PUBLIC_KEY", publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:owner@example.test");
};

it("a key of the wrong length leaves Web Push off", ({ onTestFinished }) => {
  const keys = generateVAPIDKeys();
  const short = (key: string) => Buffer.from(key, "base64url").subarray(1).toString("base64url");
  for (const [publicKey, privateKey] of [[short(keys.publicKey), keys.privateKey], [keys.publicKey, short(keys.privateKey)]] as const) {
    withKeys(publicKey, privateKey, onTestFinished);
    expect(pushConfigured()).toBe(false);
    expect(pushPublicKey()).toBeNull();
  }
});

it("a message is signed with ES256 by the private half of the key browsers subscribed with", async ({ onTestFinished }) => {
  const keys = generateVAPIDKeys();
  withKeys(keys.publicKey, keys.privateKey, onTestFinished);
  const device = createECDH("prime256v1");
  device.generateKeys();
  await defaultSender({ endpoint: "https://fcm.googleapis.com/send/x", keys: { p256dh: device.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") } }, "hello");

  const authorization = String(sent.at(-1)!.headers.Authorization);
  const [, jwt, key] = /^vapid t=([^,]+), k=(.+)$/.exec(authorization)!;
  expect(key).toBe(pushPublicKey());
  const [header, claims, signature] = jwt!.split(".") as [string, string, string];
  expect(JSON.parse(Buffer.from(header, "base64url").toString()).alg).toBe("ES256");
  const point = Buffer.from(pushPublicKey()!, "base64url");
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
  expect(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
});
