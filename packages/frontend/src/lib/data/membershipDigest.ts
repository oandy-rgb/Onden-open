// The readable set's digest as the app computes it, to compare with the
// server's (GET /api/sync/membership/digest). The rule — sorting, buckets,
// hashing — is @onden/markdown syncProtocol.ts's membershipDigestOf, which
// the server runs too; the app passes the browser's asynchronous SHA-256
// (webCryptoSha256), so its result is a promise.
// The membership reconcile (membershipReconcile.ts) compares its local set
// with the server's this way before paging, and pages only the buckets that
// differ. Equal digests are the only thing that lets it skip work.

export { webCryptoSha256, type Sha256Hex } from "../hex";

/** The buckets whose digests differ, including those only one side has. */
export function unequalBuckets(local: Record<string, string>, remote: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const [key, value] of Object.entries(local)) if (remote[key] !== value) out.add(key);
  for (const [key, value] of Object.entries(remote)) if (local[key] !== value) out.add(key);
  return [...out].sort();
}
