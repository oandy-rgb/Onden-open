// nginx's access log names the client the way the backend sees it (behind the bundled Caddy, the browser and not Caddy's
// container: ASVS 5.0 V15.3.4) and writes no query string, which carries search words and invite tokens. Reads the config
// text; the lines were also checked against a real nginx when they were written.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const conf = readFileSync(new URL("../../../../docker/nginx/nginx.conf", import.meta.url), "utf8");
const format = /log_format onden ([^;]*);/.exec(conf)?.[1] ?? "";

describe("nginx's access log", () => {
  it("starts with the client address nginx forwards to the backend, and is the format in use", () => {
    expect(format.startsWith("'$onden_client_ip ")).toBe(true);
    expect([...conf.matchAll(/^\s*access_log ([^;]*);/gm)].map((m) => m[1])).toEqual(["/var/log/nginx/access.log onden"]);
  });

  it("writes each request's time with its offset from UTC", () => {
    // nginx's $time_local carries the offset (+0000).
    expect(format).toContain("[$time_local]");
  });

  it("logs the path without its query, for the request and for the referring page", () => {
    for (const variable of ["$request", "$request_uri", "$args", "$query_string", "$http_referer"]) {
      expect(format).not.toMatch(new RegExp(`\\${variable}(?![A-Za-z_])`));
    }
    expect(conf).toMatch(/map \$request_uri \$log_path \{\s*~\^\(\?<before_query>\[\^\?\]\*\) \$before_query;/);
    expect(conf).toMatch(/map \$http_referer \$log_referer \{\s*~\^\(\?<before_query>\[\^\?#\]\*\) \$before_query;/);
  });
});
