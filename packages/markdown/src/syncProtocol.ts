// The sync protocol rules the server and the app must apply identically,
// written once. Re-exported by sharedContract.ts (`@onden/markdown/contract`);
// both sides import them from there.
//
//   • the compact bootstrap format ("lean2"): what the encoder (backend
//     services/sync/bootstrapWire.ts) may leave out of a node and the decoder
//     (frontend lib/data/bootstrapWire.ts) puts back;
//   • the readable set's digest: how ids are sorted, grouped into buckets and
//     hashed (backend services/sync/membership.ts, GET /api/sync/membership/digest;
//     frontend lib/data/membershipReconcile.ts compares its local set this way).
//
// Both are wire formats an older app still speaks — a shell cached by the
// service worker keeps its own copy of the decoder — so a change here that
// alters the bytes sent, or the digest of a set, needs a new version
// (BOOTSTRAP_WIRE_VERSION) and the old one kept, not an edit in place.
// guards/crossPackage.guard.test.ts fails if a side retypes one of these.

// ── Compact bootstrap ("lean2") ──────────────────────────────────────────────

/** What the app sends as `X-Onden-Bootstrap` to ask for the compact format. */
export const BOOTSTRAP_HEADER_VALUE = "lean2";

/** The `wire` field of a compact bootstrap. */
export const BOOTSTRAP_WIRE_VERSION = 2;

/** Node columns the encoder leaves out when null and the decoder restores as null.
 *  A column that can be null and is not listed here would come back missing. */
export const WIRE_NODE_NULLABLE = [
  "parent_id", "presentation", "deleted_at", "deleted_by_event_id", "tag_color", "tag_schema",
  "collection_views", "reserved_key", "space_id", "last_actor", "last_modified_at",
] as const;

/** Node columns left out when they hold exactly this value; the decoder puts it
 *  back. Key order is the decoded node's key order. */
export const WIRE_NODE_DEFAULTS = {
  source_type: "manual",
  node_type: "content",
  hidden: false,
  order_stamp: "",
} as const satisfies Record<string, string | boolean>;

/** Node columns holding one string, sent as an index into the payload's `dict`. */
export const WIRE_DICT_SCALARS = ["space_id", "last_actor"] as const;

/** Node columns holding a list of strings, sent as indexes into `dict`; an empty
 *  list is left out and restored as []. */
export const WIRE_DICT_LISTS = ["class_tag_ids", "label_tag_ids", "recent_actors"] as const;

// ── Readable set digest ──────────────────────────────────────────────────────
//
//   • the set's ids (duplicates count once), sorted by UTF-16 code unit
//     (JavaScript's default sort), joined with "\n", UTF-8, SHA-256,
//     lower-case hex → `digest`;
//   • a bucket is the ids sharing their first MEMBERSHIP_BUCKET_CHARS
//     characters; each bucket's digest is the same hash over its own ids, cut
//     to its first MEMBERSHIP_BUCKET_DIGEST_HEX hex digits → `buckets[prefix]`.
//
// Equal digests mean equal sets; unequal buckets name where to look. The hash
// is the caller's: the server's is synchronous (node:crypto), the browser's is
// not (crypto.subtle), and this package uses neither.

export const MEMBERSHIP_BUCKET_CHARS = 2;
const MEMBERSHIP_BUCKET_DIGEST_HEX = 16;

type MembershipSetDigest = { count: number; digest: string; buckets: Record<string, string> };

/** The bucket an id belongs to. */
export function membershipBucketOf(id: string): string {
  return id.slice(0, MEMBERSHIP_BUCKET_CHARS);
}

/** The digest and bucket digests of `ids`, with `sha256` (text → lower-case hex
 *  of its UTF-8 SHA-256). A synchronous hash gives the result; an asynchronous
 *  one, a promise of it.
 *
 *    membershipDigestOf(readable, sha256Hex)                 // server
 *    await membershipDigestOf(held, webCryptoSha256()!)      // app */
export function membershipDigestOf(ids: Iterable<string>, sha256: (text: string) => string): MembershipSetDigest;
export function membershipDigestOf(ids: Iterable<string>, sha256: (text: string) => Promise<string>): Promise<MembershipSetDigest>;
export function membershipDigestOf(ids: Iterable<string>, sha256: (text: string) => string | Promise<string>): MembershipSetDigest | Promise<MembershipSetDigest> {
  const sorted = [...new Set(ids)].sort();
  const groups = new Map<string, string[]>();
  for (const id of sorted) {
    const key = membershipBucketOf(id);
    const group = groups.get(key);
    if (group) group.push(id); else groups.set(key, [id]);
  }
  const keys = [...groups.keys()];
  const hashes = [sorted.join("\n"), ...[...groups.values()].map((group) => group.join("\n"))].map(sha256);
  const assemble = ([digest, ...bucketHashes]: string[]): MembershipSetDigest => {
    const buckets: Record<string, string> = {};
    keys.forEach((key, i) => { buckets[key] = bucketHashes[i].slice(0, MEMBERSHIP_BUCKET_DIGEST_HEX); });
    return { count: sorted.length, digest, buckets };
  };
  return hashes.every((hash): hash is string => typeof hash === "string")
    ? assemble(hashes)
    : Promise.all(hashes).then(assemble);
}
