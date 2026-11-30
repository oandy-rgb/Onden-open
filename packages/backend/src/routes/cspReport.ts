// POST /api/csp-report: browsers send here what the app page's Content-Security-Policy reported (@onden/markdown appCsp.ts,
// services/cspReports.ts logs it). Mounted before the sign-in guard in app.ts: the sign-in page reports too, and a
// browser sends a report on its own, with no session attached.

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CSP_REPORT_MAX_BYTES, recordCspReport } from "../services/cspReports.js";
import { StatusError } from "../statusError.js";
import { readJsonBody } from "./params.js";

const router = new Hono();

router.post("/", bodyLimit({
  maxSize: CSP_REPORT_MAX_BYTES,
  onError: () => { throw new StatusError(413, "body_too_large"); },
}), async (c) => {
  // A body that is not JSON is a 400 (readJsonBody).
  await recordCspReport(await readJsonBody(c));
  return c.body(null, 204);
});

export default router;
