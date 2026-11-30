// POST /api/csp-report (routes/cspReport.ts, services/cspReports.ts): a browser's report of the app page's
// Content-Security-Policy is taken without a session, logged without anything from the page's content, and only at a
// bounded rate.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_CSP_REPORT_PATH } from "@onden/markdown/contract";
import { log } from "../logger.js";
import { CSP_REPORT_MAX_BYTES } from "../services/cspReports.js";

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

const SAMPLE = "const secretNoteText = 1";
const NOTE_ID = "0b6f3c1e-8a7d-4c55-9a51-2f1f3f2d9c11";
const report = (fields: Record<string, unknown> = {}) => ({
  "csp-report": {
    "document-uri": `https://notes.example/?view=notes&node=${NOTE_ID}`,
    referrer: `https://notes.example/?node=${NOTE_ID}`,
    "violated-directive": "script-src-elem",
    "effective-directive": "script-src-elem",
    "original-policy": "default-src 'self'",
    disposition: "report",
    "blocked-uri": "https://cdn.example/lib.js?key=abc",
    "source-file": `https://notes.example/_astro/page.js?node=${NOTE_ID}`,
    "line-number": 12,
    "column-number": 4,
    "script-sample": SAMPLE,
    "status-code": 200,
    ...fields,
  },
});
const post = (body: string, headers: Record<string, string> = {}) => app.request(APP_CSP_REPORT_PATH, {
  method: "POST",
  headers: { "content-type": "application/csp-report", host: "notes.example", origin: "https://notes.example", ...headers },
  body,
});

const warn = vi.spyOn(log, "warn");
// The rate window is a minute of the clock: each test starts in a fresh minute.
vi.useFakeTimers({ toFake: ["Date"] });
let clock = Date.now();
beforeEach(() => {
  vi.setSystemTime((clock += 61_000));
  warn.mockClear();
});
const cspLines = () => warn.mock.calls.filter(([tag]) => tag === "csp");
/** What one report with these fields logs (null: nothing). Example: logged({ "blocked-uri": "eval" })?.blocked → "eval" */
const logged = async (fields: Record<string, unknown>) => {
  warn.mockClear();
  await post(JSON.stringify(report(fields)));
  return (cspLines()[0]?.[2] ?? null) as Record<string, unknown> | null;
};

describe("POST /api/csp-report", () => {
  it("takes a report with no session and logs the rule, the blocked origin and the file and line", async () => {
    const res = await post(JSON.stringify(report()));
    expect(res.status).toBe(204);
    expect(cspLines()).toEqual([["csp", "page policy violation", {
      directive: "script-src-elem",
      blocked: "https://cdn.example",
      source: "https://notes.example/_astro/page.js",
      line: 12,
      column: 4,
      disposition: "report",
    }]]);
  });

  it("logs nothing of the page's content: no sample, page address, referrer, query or policy text", async () => {
    await post(JSON.stringify(report()));
    await post(JSON.stringify(report({ "blocked-uri": "inline", "source-file": `https://notes.example/?node=${NOTE_ID}` })));
    const logged = JSON.stringify(cspLines());
    expect(cspLines()).toHaveLength(2);
    for (const secret of [SAMPLE, NOTE_ID, "key=abc", "default-src", "view=notes"]) expect(logged).not.toContain(secret);
  });

  it("logs a bounded number of reports a minute, refusing the rest with 429, and takes them again the next minute", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 100; i++) statuses.push((await post(JSON.stringify(report()))).status);
    const taken = statuses.filter((s) => s === 204).length;
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThanOrEqual(60);
    expect(statuses).toEqual([...Array(taken).fill(204), ...Array(100 - taken).fill(429)]);
    expect(cspLines()).toHaveLength(taken);
    vi.setSystemTime((clock += 61_000));
    expect((await post(JSON.stringify(report()))).status).toBe(204);
  });

  it("refuses a body over the size cap without logging it, and a body that is not JSON", async () => {
    const big = JSON.stringify(report({ "script-sample": "x".repeat(CSP_REPORT_MAX_BYTES) }));
    expect((await post(big)).status).toBe(413);
    expect((await post("not json")).status).toBe(400);
    expect(cspLines()).toEqual([]);
  });

  it("ignores JSON that is not a CSP report", async () => {
    expect((await post(JSON.stringify({ hello: "world" }))).status).toBe(204);
    expect((await post(JSON.stringify([{ type: "csp-violation" }]))).status).toBe(204);
    expect(cspLines()).toEqual([]);
  });
});

describe("what one report logs", () => {
  it("keeps the browser's own words and schemes, never a data or blob address itself", async () => {
    const blocked = async (uri: string) => (await logged({ "blocked-uri": uri }))?.blocked;
    expect(await blocked("inline")).toBe("inline");
    expect(await blocked("eval")).toBe("eval");
    expect(await blocked("data:image/png;base64,AAAA")).toBe("data:");
    expect(await blocked(`blob:https://notes.example/${NOTE_ID}`)).toBe("blob:");
    expect(await blocked("wss://relay.example/socket?token=t")).toBe("wss://relay.example");
    expect(await blocked("<svg onload=alert(1)>")).toBe("other");
  });

  it("logs a bounded number of characters however long the blocked address or file is", async () => {
    // Each report stays under CSP_REPORT_MAX_BYTES: one long field at a time.
    const host = `${"a".repeat(60)}.`.repeat(100) + "example";
    const longScheme = `${"x".repeat(6_000)}:payload`;
    const long = [`https://${host}/x.js`, `wss://${host}`, longScheme];
    for (const uri of long) {
      const asBlocked = await logged({ "blocked-uri": uri });
      expect(asBlocked?.blocked).toBe("other");
      const asSource = await logged({ "source-file": uri });
      expect(String(asSource?.source).length).toBeLessThanOrEqual(20); // "other", or a short scheme such as "wss:"
      expect(JSON.stringify(asBlocked).length + JSON.stringify(asSource).length).toBeLessThan(1_000);
    }
    expect((await logged({ "blocked-uri": "https://cdn.example/x.js" }))?.blocked).toBe("https://cdn.example");
  });

  it("falls back to the violated directive, and logs nothing for a report that names none", async () => {
    expect((await logged({ "effective-directive": undefined, "violated-directive": "img-src 'self'" }))?.directive).toBe("img-src");
    expect(await logged({ "effective-directive": undefined, "violated-directive": undefined })).toBeNull();
    expect((await logged({ "effective-directive": "x; drop table" }))?.directive).toBe("other");
  });
});
