// Outbound TLS checks the server's certificate (ASVS V12.3.2). The two outbound clients are run against a server with a
// certificate nobody signed. That nothing turns the check off (every other client here is Node's or a browser's) is
// packages/markdown/src/test/guards/tlsVerification.guard.test.ts.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { send } from "../services/agentRuntime/api/protocols/http.js";
import { safeFetch } from "../services/safeFetch.js";

let dir = "", cert = "", url = "", server: Server, asked = 0;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "onden-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  cert = readFileSync(join(dir, "cert.pem"), "utf8");
  server = createServer({ cert, key: readFileSync(join(dir, "key.pem")) }, (_req, res) => { asked += 1; res.end("ok"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

describe("outbound TLS refuses a certificate it cannot verify", () => {
  it("the test server does answer a client that trusts its certificate", async () => {
    const status = await new Promise((resolve, reject) => { request(url, { ca: cert }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject).end(); });
    expect(status).toBe(200);
  });

  it("safeFetch and the AI service client fail, and no request reaches the server", async () => {
    asked = 0;
    await expect(safeFetch(url, { allowPrivateAddresses: true })).rejects.toThrow(/certificate/i);
    await expect(send(url, { method: "POST", headers: { authorization: "Bearer k" }, body: {} })).rejects.toMatchObject({ code: "api_unreachable" });
    expect(asked).toBe(0);
  });
});
