// Violation reports of the app page's Content-Security-Policy (@onden/markdown appCsp.ts), sent by browsers to
// POST /api/csp-report (routes/cspReport.ts). Only the shape of a violation is logged: which rule, which origin the blocked
// thing came from, and which file and line asked for it. The page address, the referrer and the sample of the blocked
// code are never kept: they can carry a note's id or a piece of its text.

import { cutToUnits } from "@onden/markdown";
import { log } from "../logger.js";
import { InMemoryRateLimiter } from "./agentTools/index.js";

/** A report body larger than this is refused (413) before it is read: a real one is well under 2 KB. */
export const CSP_REPORT_MAX_BYTES = 16 * 1024;

/** Reports logged per minute for the whole server; the rest are refused (429) and not logged. */
const CSP_REPORTS_PER_MINUTE = 30;

/** What gets logged for one violation. */
interface CspViolationSummary {
  /** The rule that fired (`script-src-elem`, `img-src`…). */
  directive: string;
  /** Where the blocked thing came from: an origin, a scheme (`data:`), or the browser's word for it (`inline`, `eval`). */
  blocked: string;
  /** The file that asked for it, without query or fragment; null when the browser names none. */
  source: string | null;
  line: number | null;
  column: number | null;
  /** "report" while the policy only reports, "enforce" once it blocks. */
  disposition: "report" | "enforce" | null;
}

/** The loggable part of a `report-uri` body (`{ "csp-report": { … } }`); null when the body is not one.
 *  Example: cspViolationSummary({ "csp-report": { "effective-directive": "script-src-elem",
 *    "blocked-uri": "https://cdn.example/x.js?k=1", "source-file": "https://app.example/_astro/a.js?v=2", "line-number": 3,
 *    "script-sample": "…" } })
 *  → { directive: "script-src-elem", blocked: "https://cdn.example", source: "https://app.example/_astro/a.js",
 *      line: 3, column: null, disposition: null } */
function cspViolationSummary(body: unknown): CspViolationSummary | null {
  const report = isRecord(body) ? body["csp-report"] : null;
  if (!isRecord(report)) return null;
  const directive = text(report["effective-directive"]) ?? text(report["violated-directive"])?.split(" ")[0] ?? null;
  if (!directive) return null;
  const disposition = report.disposition === "report" || report.disposition === "enforce" ? report.disposition : null;
  return {
    directive: /^[a-z-]{1,40}$/.test(directive) ? directive : "other",
    blocked: blockedOrigin(text(report["blocked-uri"]) ?? ""),
    source: sourceFile(text(report["source-file"])),
    line: count(report["line-number"]),
    column: count(report["column-number"]),
    disposition,
  };
}

const limiter = new InMemoryRateLimiter(60_000, CSP_REPORTS_PER_MINUTE);

/** Logs one report (the request's parsed JSON body) at a bounded rate. Over the rate: RateLimitError (429), nothing
 *  logged. A body that is not a CSP report is ignored.
 *  Example: await recordCspReport(await readJsonBody(c)); */
export async function recordCspReport(body: unknown): Promise<void> {
  const summary = cspViolationSummary(body);
  if (!summary) return;
  await limiter.check("csp-report");
  log.warn("csp", "page policy violation", { ...summary });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** Longest host name DNS allows; a longer one is not a real address, only a way to make the log line long. */
const MAX_HOST_LENGTH = 253;
/** A scheme or browser word longer than this is logged as "other". */
const MAX_WORD_LENGTH = 20;

const word = (v: string): string => (v.length <= MAX_WORD_LENGTH ? v : "other");

/** Every value comes out bounded: an origin with a host of at most 253 characters, a short scheme or word, or "other". */
function blockedOrigin(blocked: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(blocked)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https" || scheme === "ws" || scheme === "wss") {
    try {
      const url = new URL(blocked);
      return url.hostname.length <= MAX_HOST_LENGTH ? url.origin : "other";
    } catch { return `${scheme}:`; }
  }
  if (scheme) return word(`${scheme}:`);
  return /^[a-z-]{1,20}$/.test(blocked) ? blocked : "other";
}

function sourceFile(source: string | null): string | null {
  if (!source) return null;
  try {
    const url = new URL(source);
    if (url.protocol !== "http:" && url.protocol !== "https:") return word(url.protocol);
    if (url.hostname.length > MAX_HOST_LENGTH) return "other";
    return cutToUnits(`${url.origin}${url.pathname}`, 300);
  } catch {
    return /^[a-z-]{1,20}$/.test(source) ? source : "other";
  }
}
