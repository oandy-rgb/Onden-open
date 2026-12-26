// The one self-contained token Onden issues is Web Push's VAPID signature (ASVS V9.2.4): one key signs for every push service,
// so each signature names the service it is for. The shipped sender, with only the network answered here.
import https from "node:https";
import { createECDH, createPublicKey, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as webpush from "web-push";
import { defaultSender } from "../services/webPush.js";

const keys = webpush.generateVAPIDKeys();
vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
vi.stubEnv("VAPID_SUBJECT", "mailto:owner@onden.test");
afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("the VAPID signature of a push", () => {
  it("is valid only for the push service it is sent to, and runs out within a day", async () => {
    const sent: string[] = [];
    vi.spyOn(https, "request").mockImplementation(((options: { headers: Record<string, string> }, answer: (res: EventEmitter & { statusCode: number }) => void) => {
      sent.push(options.headers.Authorization!);
      const request = Object.assign(new EventEmitter(), {
        write: () => true,
        end: () => {
          const res = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} });
          answer(res);
          res.emit("end");
        },
        destroy: () => {},
      });
      return request;
    }) as never);

    const device = createECDH("prime256v1");
    device.generateKeys();
    const target = { keys: { p256dh: device.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") } };
    const services = ["https://fcm.googleapis.com", "https://web.push.apple.com"];
    for (const origin of services) await defaultSender({ ...target, endpoint: `${origin}/send/abc` }, "hello");

    const point = Buffer.from(keys.publicKey, "base64url");
    const publicKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
    const claims = sent.map((header) => {
      const [head, body, signature] = /t=([^,]+),/.exec(header)![1]!.split(".");
      expect(verify("sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
      return JSON.parse(Buffer.from(body!, "base64url").toString()) as { aud: string; exp: number };
    });
    expect(claims.map((c) => c.aud)).toEqual(services);
    for (const { exp } of claims) expect(exp - Date.now() / 1000).toBeLessThanOrEqual(24 * 3600);
  });
});
