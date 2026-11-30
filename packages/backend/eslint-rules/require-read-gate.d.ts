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
};
declare const rule: unknown;
export default rule;
