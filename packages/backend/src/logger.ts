// ── Structured leveled logger ────────────────────────────────────────────
// Zero-dependency adapter over console — NOT a logging framework. The default
// "human" format is one line per record, `<UTC time> [tag] message key=value`:
// operational habits (docker logs, grep) are built around `[tag] message`.
//
// What every record keeps to, in both formats (the one owner of these rules):
//   - its time, in UTC;
//   - it cannot start another record: line breaks and control characters in
//     what was passed in are written as escapes, and the lines of an Error's
//     stack continue indented;
//   - no email address, Onden token, Bearer credential or password in a URL.
//
// The two knobs a deployment needs:
//
//   LOG_LEVEL  = debug|info|warn|error (default "info") — severity floor.
//   LOG_FORMAT = json — one JSON object per line ({ts, level, tag, msg,
//                ...fields}) for log shippers; anything else = human format.
//
// Both are read PER CALL, not at module load: dotenv/test setup may run after
// this module is imported (ESM import hoisting), and tests flip the env
// mid-process. The cost is two property reads per log line — irrelevant next
// to the I/O of the line itself.
//
// API mirrors the existing call sites (`console.error("[outbox] reap failed", e)`)
// with the tag split out and the error carried as a field:
//
//   log.error("outbox", "reap failed", { err: e });
//
// Errors are special-cased in both formats — a raw Error JSON.stringifies to
// `{}` (message/stack are non-enumerable), which is exactly the silent
// information loss a structured format must not introduce.

import { config, onConfigWarning } from "./config.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// Unknown/typo'd LOG_LEVEL falls back to "info" rather than throwing or going
// silent: a misconfigured logger that suppresses everything is worse than one
// that ignores the misconfiguration.
function parseLevel(raw: string | undefined): LogLevel {
  return raw === "debug" || raw === "info" || raw === "warn" || raw === "error" ? raw : "info";
}

// What never reaches a log, whoever passed it in. Applied to the values themselves, before either format writes them
// (written first, a line break or a space would be `\n` or `%20`, and a pattern would read past it). A token is its prefix
// and a random part, with further parts after dots (ondr_<family>.<secret>).
const SECRETS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\/\/[^/\s:@"']*:[^/\s@"']+@/g, "//[redacted]@"],
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[email]"],
  [/(ond[a-z]_)[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*/g, "$1[redacted]"],
  [/Bearer(?:\s|%20)+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
];
const scrub = (text: string): string => SECRETS.reduce((out, [pattern, by]) => out.replace(pattern, by), text);

// Line breaks and control characters (a tab stays) as visible escapes: a value from a request must not look like a line of
// its own, or move a terminal's cursor over another one.
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/g;
const escapeControl = (text: string): string => text.replace(CONTROL, (c) =>
  c === "\n" ? "\\n" : c === "\r" ? "\\r" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** What a failure was, without its message: the code Node or our own error class names, else the error's name. A message
 *  can quote an address with a key in it, or a note's words; a code cannot. */
export function failureCode(e: unknown): string {
  const of = (v: unknown): string | null => {
    const code = (v as { code?: unknown } | null | undefined)?.code;
    return typeof code === "string" ? code : null;
  };
  const cause = (e as { cause?: unknown } | null | undefined)?.cause;
  const codes = [of(e), of(cause)].filter((c) => c !== null);
  return codes.length ? codes.join("/") : e instanceof Error ? e.name : "error";
}

// A field as either format may write it: every string in it scrubbed, an Error as its message and stack (raw, it
// JSON.stringifies to `{}`), a cycle cut.
function clean(v: unknown, above: Set<object> = new Set()): unknown {
  if (typeof v === "string") return scrub(v);
  if (typeof v === "bigint") return String(v);
  if (typeof v !== "object" || v === null) return v;
  if (above.has(v)) return "[circular]";
  above.add(v);
  const own = v instanceof Error
    ? { message: v.message, ...(v.stack ? { stack: v.stack } : {}) }
    : typeof (v as { toJSON?: unknown }).toJSON === "function" ? (v as { toJSON(): unknown }).toJSON() : v;
  const out = typeof own !== "object" || own === null ? clean(own, above)
    : Array.isArray(own) ? own.map((item) => clean(item, above))
    : Object.fromEntries(Object.entries(own).map(([k, item]) => [scrub(k), clean(item, above)]));
  above.delete(v);
  return out;
}

// Human rendering of a cleaned field. Strings pass through unquoted (the human format optimizes for eyeballs, not
// parsers); an Error renders its stack, the further lines indented (Safari's stack leaves the message out, so it is put in
// front); everything else is its JSON.
function humanValue(original: unknown, value: unknown): string {
  if (original instanceof Error) {
    const { message, stack } = value as { message: string; stack?: string };
    const said = `${original.name}: ${message}`;
    return (stack === undefined ? said : stack.includes(message) ? stack : `${said}\n${stack}`).split("\n").map(escapeControl).join("\n    ");
  }
  return escapeControl(typeof value === "string" ? value : JSON.stringify(value) ?? String(value));
}

export interface LoggerOptions {
  /** Severity floor; overrides LOG_LEVEL. Tests inject this. */
  level?: string;
  /** "json" for line-JSON output; overrides LOG_FORMAT. */
  format?: string;
  /** Output sink; overrides the console.* default. Tests capture lines here. */
  sink?: (level: LogLevel, line: string) => void;
}

export interface Logger {
  debug(tag: string, msg: string, fields?: LogFields): void;
  info(tag: string, msg: string, fields?: LogFields): void;
  warn(tag: string, msg: string, fields?: LogFields): void;
  error(tag: string, msg: string, fields?: LogFields): void;
}

// Default sink keeps the console-method ↔ severity mapping the raw call sites
// had (warn → console.warn, error → console.error), so stderr/stdout routing
// and any console capture in the test harness behave exactly as before.
function consoleSink(level: LogLevel, line: string): void {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const sink = opts.sink ?? consoleSink;

  const emit = (level: LogLevel, tag: string, msg: string, fields?: LogFields): void => {
    const floor = parseLevel(opts.level ?? config.str("LOG_LEVEL"));
    if (RANK[level] < RANK[floor]) return;

    const format = opts.format ?? config.str("LOG_FORMAT");
    const entries = Object.entries(fields ?? {}).map(([k, v]) => [scrub(k), v, clean(v)] as const);
    if (format === "json") {
      const record: Record<string, unknown> = { ts: new Date().toISOString(), level, tag: scrub(tag), msg: scrub(msg) };
      for (const [k, , value] of entries) record[k] = value;
      // JSON escapes the C0 controls itself; the rest (C1, U+2028, U+2029) can only be inside its strings.
      sink(level, escapeControl(JSON.stringify(record)));
      return;
    }

    // Human format: `[tag] message` after the time, with any structured fields
    // appended as ` key=value` so nothing passed to the logger is lost.
    let line = `${new Date().toISOString()} [${escapeControl(scrub(tag))}] ${escapeControl(scrub(msg))}`;
    for (const [k, original, value] of entries) {
      line += ` ${escapeControl(k)}=${humanValue(original, value)}`;
    }
    sink(level, line);
  };

  return {
    debug: (tag, msg, fields) => emit("debug", tag, msg, fields),
    info: (tag, msg, fields) => emit("info", tag, msg, fields),
    warn: (tag, msg, fields) => emit("warn", tag, msg, fields),
    error: (tag, msg, fields) => emit("error", tag, msg, fields),
  };
}

/** The process-wide logger. Level/format resolve from the env on every call. */
export const log = createLogger();
onConfigWarning((msg) => log.warn("config", msg));
