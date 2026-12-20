// First import of the worker: the environment config.ts and db.ts read at import time.
// ES modules evaluate in import order, so this must come before anything that imports db.ts.
// (`process` is the build's stand-in object: packages/backend/browser-shims/globals.mjs.)
import { randomBytes } from "node:crypto";
import { installUuidPolyfill } from "@onden/markdown/contract";
import { setEnvironment } from "../config.js";

// The browser version also runs from a page that is not a secure context (plain http on a LAN address: nothing refuses
// to start there, the saved copy falls back to IndexedDB), and there `crypto.randomUUID` does not exist in this worker.
// The backend calls it directly and through node:crypto's stand-in (browser-shims/crypto.mjs), so it is put in place
// here, before any module that could call it runs.
installUuidPolyfill();

const secret = randomBytes(32).toString("hex"); // the browser build's node:crypto shim (browser-shims/crypto.mjs)

setEnvironment({
  // Real sessions (the native-origin bypass is forced off in production). Nothing here is reachable from
  // another machine: the worker answers only its own page.
  NODE_ENV: "production",
  ONDEN_DB_DRIVER: "pglite",
  // PGlite runs in memory; worker.ts saves copies to OPFS / IndexedDB (snapshotStore.ts).
  ONDEN_PGLITE_DIR: "memory://",
  // The session cookie is signed with a secret made on every start: the worker signs in again each time.
  BETTER_AUTH_SECRET: secret,
  BETTER_AUTH_URL: "http://localhost",
  LOG_LEVEL: "warn",
  ONDEN_BROWSER_APP: "1",
  // Whether this browser version is one of the owner's devices (browser/peerNode.ts): on unless the build switched it off (scripts/build-browser.mjs bakes "0" for an explicit off; the same variable
  // and meaning as a server's and the desktop's: services/peerTransportSwitch.ts). The second is the startup guard's test-only variable, set only by a test build.
  ONDEN_PEER_TRANSPORT: typeof __ONDEN_PEER_TRANSPORT__ === "string" ? __ONDEN_PEER_TRANSPORT__ : "",
  ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: typeof __ONDEN_PEER_TRANSPORT_UNFINISHED_TEST__ === "string" ? __ONDEN_PEER_TRANSPORT_UNFINISHED_TEST__ : "",
});

// "Today" follows the browser's zone until the person picks one in settings.
setEnvironment({ ONDEN_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
export {};
