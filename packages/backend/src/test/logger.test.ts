import { describe, it, expect, afterEach } from "vitest";
import { createLogger, type LogLevel } from "../logger.js";

// logger.ts is the ops floor's single output chokepoint: every converted call
// site (`[http]`, `[outbox]`, `[dispatcher]`, `[task-scheduler]`, boot lines)
// funnels through it, so a regression here silently degrades EVERY operational
// signal at once. Three contracts are load-bearing:
//
//   1. Level filtering — LOG_LEVEL (default "info") is a severity floor;
//      an unknown value must fall back to "info", never to "log nothing".
//   2. LOG_FORMAT=json — one parseable JSON object per line with the fixed
//      envelope {ts, level, tag, msg} plus caller fields. Errors must survive
//      serialization (a raw Error JSON.stringifies to `{}`).
//   3. Human format (the default) — stays `[tag] message`, the shape docker
//      logs / grep habits are built around, with fields appended as key=value.
//
// The logger reads env PER CALL (dotenv/tests run after module import), so the
// env-fallback tests mutate process.env directly and restore in afterEach.

type Line = { level: LogLevel; line: string };

function capture(): { lines: Line[]; sink: (level: LogLevel, line: string) => void } {
  const lines: Line[] = [];
  return { lines, sink: (level, line) => lines.push({ level, line }) };
}

const envBefore = { LOG_LEVEL: process.env.LOG_LEVEL, LOG_FORMAT: process.env.LOG_FORMAT };
afterEach(() => {
  if (envBefore.LOG_LEVEL === undefined) delete process.env.LOG_LEVEL;
  else process.env.LOG_LEVEL = envBefore.LOG_LEVEL;
  if (envBefore.LOG_FORMAT === undefined) delete process.env.LOG_FORMAT;
  else process.env.LOG_FORMAT = envBefore.LOG_FORMAT;
});

describe("logger — level filtering", () => {
  it("default floor is info: debug suppressed, info/warn/error pass", () => {
    delete process.env.LOG_LEVEL;
    const { lines, sink } = capture();
    const log = createLogger({ sink });
    log.debug("t", "d");
    log.info("t", "i");
    log.warn("t", "w");
    log.error("t", "e");
    expect(lines.map((l) => l.level)).toEqual(["info", "warn", "error"]);
  });

  it("explicit floor filters strictly below it", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, level: "warn" });
    log.debug("t", "d");
    log.info("t", "i");
    log.warn("t", "w");
    log.error("t", "e");
    expect(lines.map((l) => l.level)).toEqual(["warn", "error"]);
  });

  it("level=debug lets everything through", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, level: "debug" });
    log.debug("t", "d");
    log.info("t", "i");
    expect(lines).toHaveLength(2);
  });

  it("unknown LOG_LEVEL falls back to info (never to silence)", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, level: "verbose-typo" });
    log.debug("t", "d");
    log.info("t", "i");
    expect(lines.map((l) => l.level)).toEqual(["info"]);
  });

  it("reads LOG_LEVEL from env per call — a mid-process change takes effect", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "human" }); // Test level changes independently of the host's LOG_FORMAT.
    process.env.LOG_LEVEL = "error";
    log.warn("t", "suppressed");
    process.env.LOG_LEVEL = "debug";
    log.debug("t", "now visible");
    expect(lines.map((l) => l.line.slice(l.line.indexOf("[")))).toEqual(["[t] now visible"]);
  });
});

describe("logger — LOG_FORMAT=json", () => {
  it("emits one JSON object per line with {ts, level, tag, msg, ...fields}", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "json" });
    log.info("http", "GET /api/site 200 12ms", { status: 200, ms: 12 });
    expect(lines).toHaveLength(1);
    const obj = JSON.parse(lines[0].line);
    expect(obj.level).toBe("info");
    expect(obj.tag).toBe("http");
    expect(obj.msg).toBe("GET /api/site 200 12ms");
    expect(obj.status).toBe(200);
    expect(obj.ms).toBe(12);
    // ts must be a parseable ISO timestamp, not a locale string.
    expect(Number.isNaN(Date.parse(obj.ts))).toBe(false);
  });

  it("serializes Error fields with message + stack (raw Error stringifies to {})", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "json" });
    log.error("outbox", "reap failed", { err: new Error("boom") });
    const obj = JSON.parse(lines[0].line);
    expect(obj.err.message).toBe("boom");
    expect(typeof obj.err.stack).toBe("string");
    expect(obj.err.stack).toContain("boom");
  });

  it("a circular field value is cut instead of dropping the line", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "json" });
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    log.info("t", "circular", { loop });
    const obj = JSON.parse(lines[0].line);
    expect(obj.msg).toBe("circular");
    expect(obj.loop).toEqual({ self: "[circular]" });
  });

  it("reads LOG_FORMAT from env per call", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink });
    process.env.LOG_FORMAT = "json";
    log.info("t", "hello");
    expect(() => JSON.parse(lines[0].line)).not.toThrow();
  });
});

describe("logger — human format (default)", () => {
  it("is the UTC time, then `[tag] message`", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink }); // no LOG_FORMAT → human
    delete process.env.LOG_FORMAT;
    log.info("http", "GET /api/site 200 12ms");
    expect(lines[0].line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[http\] GET \/api\/site 200 12ms$/);
  });

  it("appends fields as key=value", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink });
    delete process.env.LOG_FORMAT;
    log.warn("outbox", "re-dirtied mid-drain", { rows: 3 });
    expect(lines[0].line.endsWith("Z [outbox] re-dirtied mid-drain rows=3")).toBe(true);
  });

  it("renders Error fields as their stack (what console.error(msg, e) showed)", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink });
    delete process.env.LOG_FORMAT;
    log.error("dispatcher", "catchup failed", { err: new Error("kaput") });
    expect(lines[0].line).toContain("[dispatcher] catchup failed");
    expect(lines[0].line).toContain("kaput");
  });
});

describe("logger — what no record holds, in either format", () => {
  const forged = "x\r\n2026-01-01T00:00:00.000Z [auth] signed in\u001b[2K\u2028y";

  it("a line break or control character in what was passed cannot start a record", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "human" });
    log.warn("t", forged, { value: forged, list: [forged] });
    expect(lines[0].line).not.toMatch(/[\u0000-\u001f\u2028\u2029]/);
    expect(lines[0].line).toContain("x\\r\\n2026-01-01");
  });

  it("puts the message in front of a stack that leaves it out (Safari's does)", () => {
    const lines: string[] = [];
    const err = Object.assign(new Error("boom"), { stack: "at worker.js:1:2" });
    createLogger({ format: "text", sink: (_l, line) => lines.push(line) }).error("t", "failed", { err });
    expect(lines[0]).toContain("err=Error: boom\n    at worker.js:1:2");
  });

  it("an Error's stack continues indented, so no further line of it starts a record", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "human" });
    log.error("t", "failed", { err: new Error(forged) });
    const [, ...rest] = lines[0].line.split("\n");
    expect(rest.length).toBeGreaterThan(1);
    for (const further of rest) expect(further.startsWith("    ")).toBe(true);
    expect(lines[0].line).not.toContain("\u001b");
  });

  it("no email, Onden token, Bearer credential or password in an address is written", () => {
    const secrets = ["someone@example.test", `ondt_${"a".repeat(43)}`, "opaque-credential-123", "hunter2pass"];
    const text = `${secrets[0]} ${secrets[1]} Bearer ${secrets[2]} postgres://onden:${secrets[3]}@db:5432/onden`;
    for (const format of ["human", "json"]) {
      const { lines, sink } = capture();
      const log = createLogger({ sink, format });
      log.error("t", text, { value: text, nested: { text }, err: new Error(`\n${text}`) });
      for (const secret of secrets) expect(lines[0].line).not.toContain(secret);
      expect(lines[0].line).toContain("[email]");
      if (format === "json") expect(() => JSON.parse(lines[0].line)).not.toThrow();
    }
  });

  it.each(["human", "json"])("a token or credential is masked wherever it stands, both parts of a refresh secret (%s)", (format) => {
    const once = "s".repeat(43), family = "f".repeat(43);
    const text = `a\nondt_${once} b%20ondt_${once} c\nBearer opaque-credential-123 d%20Bearer%20opaque-credential-456 x%40y.test ondr_${family}.${once}`;
    const { lines, sink } = capture();
    const log = createLogger({ sink, format });
    log.warn("t", text, { value: text, list: [{ deeper: text }] });
    for (const secret of [once, family, "opaque-credential", "x%40y.test"]) expect(lines[0].line).not.toContain(secret);
    expect(lines[0].line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  it("JSON writes C1 controls and U+2028 as escapes, and parses back to what was passed", () => {
    const { lines, sink } = capture();
    const log = createLogger({ sink, format: "json" });
    log.warn("t", "a\u009b\u2028b");
    expect(lines[0].line).not.toMatch(/[\u007f-\u009f\u2028\u2029]/);
    expect(JSON.parse(lines[0].line).msg).toBe("a\u009b\u2028b");
  });
});
