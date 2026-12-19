// Types for the require-read-gate eslint rule's shared classification maps,
// consumed by src/test/readGuard.test.ts so the lint and the vitest backstop
// classify from one source of truth.
export declare const READ_GATE: {
  GATED: Record<string, RegExp>;
  INTERNAL: Record<string, string>;
  DEFERRED: Record<string, string>;
  /** The file reads content_nodes / rss_staging / rss_subscriptions: FROM/JOIN text, or the typed builder's calls over those tables. */
  readsNodes: (src: string) => boolean;
  /** The FROM/JOIN text only. */
  readsNodesText: (src: string) => boolean;
  /** domain_events readers: RegExp = primitive the file must reference; string = why it is not served. */
  EVENT_READS: Record<string, RegExp | string>;
  readsEvents: (src: string) => boolean;
  /** The file USES the primitive (a call or a read of it), not just names it in an import or a comment. */
  usesGate: (src: string, claimed: RegExp) => boolean;
  /** The tables that hold what a note says (node_attributes, blobs, note_versions, node_edges), classified file by file. */
  NOTE_DATA_TABLES: ReadonlySet<string>;
  /** Files that read those tables by ids a caller has already scoped: the callers (relative to src/, each must import the store) and why. */
  STORES: Record<string, { callers: string[]; why: string }>;
  /** Files that also read content_nodes: why their GATED / INTERNAL / DEFERRED entry is true of those tables too. */
  NOTE_DATA_COVERED: Record<string, string>;
  /** The file reads one of NOTE_DATA_TABLES: FROM/JOIN text, or the typed builder's calls over them. */
  readsNoteData: (src: string) => boolean;
  /** "STORES", "COVERED", the name of the bucket (a file that reads no content_nodes), or null when the file is not classified for those tables. */
  noteDataClass: (rel: string, src: string) => "STORES" | "COVERED" | "GATED" | "INTERNAL" | "DEFERRED" | null;
};
declare const rule: unknown;
export default rule;
