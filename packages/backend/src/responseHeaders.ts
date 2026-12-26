// What every answer of this server says to the browser about keeping and using it, set in one place so a new route
// cannot forget it. The server version, the desktop app and a bare backend all pass through here.

import type { MiddlewareHandler } from "hono";
import { SECURITY_HEADERS } from "@onden/markdown/contract";

/** Adds SECURITY_HEADERS and, unless the route set its own Cache-Control, `no-store`: almost every answer holds
 *  something of the signed-in person. A route whose answer may be kept (media, the map, the published site) says so.
 *  A route's own Content-Security-Policy stays, with the framing rule beside it. Mount it before every other
 *  middleware, so refusals and preflights carry the headers too. */
export function responseHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    // c.header, not c.res.headers: it also works on an answer whose headers are read-only (a redirect).
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      c.header(name, value, { append: name === "Content-Security-Policy" });
    }
  };
}
