// The app page's policy (appCsp.ts): what it must never allow, and the switch between reporting and enforcing.
import { describe, expect, it } from "vitest";
import { APP_CSP_MODE, APP_CSP_REPORT_PATH, APP_INLINE_SCRIPT_HASHES, appCspApplies, appCspHeader } from "./appCsp.js";

const directives = (value: string) => new Map(value.split("; ").map((part) => {
  const [name, ...sources] = part.split(" ");
  return [name!, sources] as const;
}));

describe("app page CSP", () => {
  it("names the header after the one switch; the policy text is the same either way", () => {
    expect(appCspHeader().name).toBe(appCspHeader(APP_CSP_MODE).name);
    expect(appCspHeader("report-only").name).toBe("Content-Security-Policy-Report-Only");
    expect(appCspHeader("enforce").name).toBe("Content-Security-Policy");
    expect(appCspHeader("enforce").value).toBe(appCspHeader("report-only").value);
  });

  it("runs only the app's own scripts and the listed inline ones: no inline code, no eval", () => {
    const d = directives(appCspHeader().value);
    const scripts = d.get("script-src")!;
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts.filter((s) => !s.startsWith("'sha256-"))).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(scripts.filter((s) => s.startsWith("'sha256-"))).toEqual(APP_INLINE_SCRIPT_HASHES.map((h) => `'${h}'`));
    for (const hash of APP_INLINE_SCRIPT_HASHES) expect(hash).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
    // Data may only be fetched from the app's own server: a script that got in cannot send a note elsewhere.
    expect(d.get("connect-src")).toEqual(["'self'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("report-uri")).toEqual([APP_CSP_REPORT_PATH]);
  });

  it("names each directive once", () => {
    const names = appCspHeader().value.split("; ").map((part) => part.split(" ")[0]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("applies to the app's HTML pages, not to the published site, the API or other files", () => {
    expect(appCspApplies("/", "text/html; charset=utf-8")).toBe(true);
    expect(appCspApplies("/404.html", "TEXT/HTML")).toBe(true);
    expect(appCspApplies("/site", "text/html")).toBe(false);
    expect(appCspApplies("/site/", "text/html")).toBe(false);
    expect(appCspApplies("/api", "text/html")).toBe(false);
    expect(appCspApplies("/sites", "text/html")).toBe(true);
    expect(appCspApplies("/site/a-note", "text/html")).toBe(false);
    expect(appCspApplies("/api/media/abc", "text/html")).toBe(false);
    expect(appCspApplies("/_astro/page.js", "text/javascript")).toBe(false);
    expect(appCspApplies("/", undefined)).toBe(false);
  });
});
