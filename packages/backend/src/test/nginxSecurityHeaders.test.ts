// The reverse proxy adds the browser-hardening headers the app and Astro do
// not send themselves. /site/* keeps its own X-Frame-Options (SiteHead.astro),
// so the proxy skips it there. The app page's Content-Security-Policy is the
// text of @onden/markdown appCsp.ts. Reads the config text; the three plain
// headers were also checked against a real nginx when they were written.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { appCspHeader, SECURITY_HEADERS } from "@onden/markdown/contract";

const conf = readFileSync(new URL("../../../../docker/nginx/nginx.conf", import.meta.url), "utf8");
/** The config text from `opening` to the closing brace written at `indent`; null when there is no such block.
 *  Example: block(/\n  server \{/, "  ") → the whole server block. */
const block = (opening: RegExp, indent: string): string | null => {
  const start = opening.exec(conf);
  if (!start) return null;
  const end = conf.indexOf(`\n${indent}}`, start.index);
  return conf.slice(start.index, end);
};

describe("nginx security headers", () => {
  it("sends the three headers on every response, including error pages", () => {
    expect(conf).toMatch(/add_header X-Frame-Options \$frame_options always;/);
    expect(conf).toMatch(/add_header X-Content-Type-Options nosniff always;/);
    expect(conf).toMatch(/add_header Referrer-Policy strict-origin-when-cross-origin always;/);
  });
  it("does not say which nginx version answers", () => {
    expect(conf).toMatch(/\n  server_tokens off;/);
    expect(conf).not.toMatch(/server_tokens (on|build)/);
  });
  it("denies framing of app routes but not /site/*", () => {
    const map = /map \$uri \$frame_options \{([\s\S]*?)\}/.exec(conf)![1]!;
    expect(map).toMatch(/\^\/site\/\s+"";/);
    expect(map).toMatch(/default\s+DENY;/);
  });
  it("repeats them in the one location that has its own add_header", () => {
    const astro = /location \/_astro\/ \{([\s\S]*?)\n    \}/.exec(conf)![1]!;
    for (const h of ["X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy"]) expect(astro).toContain(`add_header ${h}`);
  });
});

describe("nginx and SECURITY_HEADERS (the same three headers as the backend and the desktop app)", () => {
  it("writes the same values, on the server and in the location with its own headers", () => {
    const astro = /location \/_astro\/ \{([\s\S]*?)\n    \}/.exec(conf)![1]!;
    expect(conf).toContain(`map $sent_http_content_security_policy $frame_csp {\n    "" "${SECURITY_HEADERS["Content-Security-Policy"]}";\n    default "";`);
    for (const line of [
      `add_header X-Content-Type-Options ${SECURITY_HEADERS["X-Content-Type-Options"]} always;`,
      `add_header Referrer-Policy ${SECURITY_HEADERS["Referrer-Policy"]} always;`,
      "add_header Content-Security-Policy $frame_csp always;",
    ]) {
      expect(conf).toContain(`\n    ${line}`);
      expect(astro).toContain(line);
    }
  });
});

describe("the app page's Content-Security-Policy", () => {
  const { name, value } = appCspHeader();
  const expectedMaps = [
    "  map $uri $app_csp_for_path {",
    '    ~^/(site|api)(/|$) "";',
    `    default "${value}";`,
    "  }",
    "  map $sent_http_content_type $app_csp {",
    "    ~*^text/html $app_csp_for_path;",
    '    default "";',
    "  }",
  ].join("\n");
  const expectedHeader = `    add_header ${name} $app_csp always;`;
  const fix = `docker/nginx/nginx.conf must carry @onden/markdown appCsp.ts. Put these lines in its http block:\n${expectedMaps}\nand this one with the server's other add_header lines:\n${expectedHeader}\n`;

  it("is the text of appCsp.ts, under the header name its mode gives", () => {
    expect(conf.includes(expectedMaps), fix).toBe(true);
    expect(conf.includes(`\n${expectedHeader}\n`), fix).toBe(true);
    // One header line, so switching the mode cannot leave the other name behind.
    expect(conf.match(/add_header [\w-]+ \$app_csp /g)).toHaveLength(1);
    // The value sits in a double-quoted nginx string: nothing in it may end the string or read as a variable.
    expect(value).not.toMatch(/["$\\]/);
  });

  it("is set at the server level, which the locations serving pages inherit", () => {
    const server = block(/\n  server \{/, "  ")!;
    expect(server).toContain(expectedHeader);
    // nginx drops every inherited add_header in a location that has one of its own: only /_astro/ (scripts, styles) does.
    const withOwnHeaders = [...server.matchAll(/\n    location ([^{]+)\{([\s\S]*?)\n    \}/g)]
      .filter(([, , body]) => /add_header/.test(body!)).map(([, where]) => where!.trim());
    expect(withOwnHeaders).toEqual(["/_astro/"]);
    expect(block(/\n    location \/ \{/, "    ")).toContain("proxy_pass http://frontend:80;");
  });
});
