// Nothing turns certificate checking off (ASVS V12.3.2): no product source, script or deployment file of any package
// names a switch that does. That the two outbound clients do refuse an unverifiable certificate is
// packages/backend/src/test/outboundTls.test.ts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { code, sourceFiles } from "./sources";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
/** Node, pg's URL, Electron, and the command-line downloaders. */
const SWITCHES = [
  /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity|strictSSL/,
  /sslmode=no-verify/,
  /ignore-certificate-errors|setCertificateVerifyProc|certificate-error/,
  /\bcurl\b[^\n|;&]*\s(-[a-zA-Z]*k[a-zA-Z]*|--insecure)(?![\w-])/,
  /--no-check-certificate/,
];
const turnsOff = (text: string) => {
  const joined = code(text).replace(/\\\n/g, " "); // a shell command continued over lines is one command
  return SWITCHES.some((s) => s.test(joined));
};

/** Files that name a switch and may, each with why. Only shrinks. */
// ratchet:list tls-check-off
const ALLOWED: Record<string, string> = {
  "scripts/test-real-ip.sh": "curl -k against the certificate a throwaway Caddy signs for its own localhost, in a test a person runs",
};

function scanned(): string[] {
  const packages = readdirSync(join(ROOT, "packages"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `packages/${e.name}`);
  const dirs = [...packages.flatMap((p) => ["src", "scripts", "docker", "k8s"].map((d) => `${p}/${d}`)), "scripts", "docker", ".github"]
    .filter((d) => existsSync(join(ROOT, d)));
  const extensions = ["ts", "tsx", "mjs", "cjs", "js", "sh", "yml", "yaml", "conf", "json"];
  const inDirs = dirs.flatMap((d) => sourceFiles(join(ROOT, d), { extensions }));
  const rootsOfPackages = packages.flatMap((p) => readdirSync(join(ROOT, p))
    .filter((f) => /\.(ts|mjs|cjs|js|json)$/.test(f) && f !== "package-lock.json").map((f) => join(ROOT, p, f)));
  // sourceFiles keeps names with an extension only, so the Dockerfiles are named; reading a missing one fails.
  const named = ["compose.yaml", "compose.e2e.yaml", ".env.example", "package.json", "docker/postgres/Dockerfile",
    "packages/backend/docker/Dockerfile", "packages/frontend/docker/Dockerfile"].map((f) => join(ROOT, f));
  return [...inDirs, ...rootsOfPackages, ...named];
}

describe("nothing turns certificate checking off", () => {
  it("no product source, script or deployment file names a switch that does, beyond the listed ones", () => {
    const files = scanned();
    expect(files.length).toBeGreaterThan(500);
    const found = files.filter((f) => turnsOff(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f).split(sep).join("/"));
    // Both ways: a new use fails, and so does a listed file that no longer has one.
    expect(found.sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it("sees each switch, and leaves ordinary commands alone", () => {
    for (const line of [
      "https.request(u, { rejectUnauthorized: false })", "NODE_TLS_REJECT_UNAUTHORIZED=0", "postgres://h/db?sslmode=no-verify",
      'app.commandLine.appendSwitch("ignore-certificate-errors")', "session.setCertificateVerifyProc(ok)", 'app.on("certificate-error", ok)',
      "curl -k https://x", "curl -fsSk https://x", "curl --insecure https://x", "curlimages/curl \\\n  -sk https://x", "wget --no-check-certificate https://x",
    ]) expect(turnsOff(line), line).toBe(true);
    for (const line of ["curl -fsS https://x", "curl -K config.txt https://x", "curl --keepalive-time 5 https://x", "curl -s x | grep -k", "node --insecure-http-parser s.js", "sslmode=require"]) {
      expect(turnsOff(line), line).toBe(false);
    }
  });
});
