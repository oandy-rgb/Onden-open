/** Is `value` a canonical 8-4-4-4-12 hex UUID (any version, either case)?
 *  The one definition for "this looks like a node/actor/tag id" input checks. */
/** The 8-4-4-4-12 shape as a RegExp source (no anchors), for patterns that find
 *  an id inside a longer string, such as `onden://node/<id>`. */
export const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_PATTERN = new RegExp(`^${UUID_SOURCE}$`, "i");

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

// crypto.randomUUID() is a SECURE-CONTEXT-ONLY API. localhost (even over plain HTTP) counts as secure, but a page
// served over http from a LAN address (http://100.x.x.x:5000, a self-hosted server or the browser version) is not:
// there `crypto.randomUUID` is undefined, in the page and in every Worker it starts. Every write mints an id with it,
// so writes threw `crypto.randomUUID is not a function` while reads kept working. crypto.getRandomValues() is not
// gated, so the fallback builds a spec-correct v4 UUID from it. Used by the app's page and local-DB worker
// (frontend lib/uuid.ts) and the browser version's backend worker (backend browser/env.ts).

function v4FromRandomBytes(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10xx
  const hex = (from: number, to: number): string => {
    let out = "";
    for (let i = from; i < to; i++) out += b[i]!.toString(16).padStart(2, "0");
    return out;
  };
  return `${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}`;
}

/** A v4 UUID that works in insecure contexts too (a LAN address over plain HTTP). */
export function randomUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return v4FromRandomBytes();
}

/** Install the getRandomValues fallback onto crypto.randomUUID when the native one is absent (insecure context), so
 *  every existing `crypto.randomUUID()` call keeps working unchanged. Once per JS realm: the page and each Worker have
 *  their own `crypto`. Idempotent; a no-op where the native API exists. */
export function installUuidPolyfill(): void {
  if (typeof crypto === "undefined" || typeof crypto.randomUUID === "function") return;
  try {
    Object.defineProperty(crypto, "randomUUID", { value: v4FromRandomBytes, configurable: true, writable: true });
  } catch {
    /* read-only crypto (very old engines): direct randomUUID() callers still work */
  }
}
