import { isHttpUrl } from "@onden/markdown";
import { getApiBase, pageOrigin } from "./api";

// The sign-in endpoints live at `/api/auth/*` under the SITE ORIGIN, not under
// the api prefix: passing "/api" here would yield `/api/sign-in/email` (missing
// the auth segment) → 401. better-auth also requires an absolute URL, so it is
// resolved at runtime against the page origin (pageOrigin in api.ts).
//
// If getApiBase() returns an absolute URL that already contains /api
// (e.g. a pre-shim localStorage value pointing at backend:8787/api),
// strip the trailing /api. Otherwise default to the current page's origin —
// same-origin via nginx is the intended setup.
export function authBaseUrl(): string {
  if (typeof window === "undefined") return "";
  const raw = getApiBase();
  if (!raw) return pageOrigin();
  let abs = raw;
  if (!isHttpUrl(raw)) {
    abs = new URL(raw, pageOrigin()).toString();
  }
  return abs.replace(/\/+$/, "").replace(/\/api$/, "");
}
