/** Refusals that say "this computer was removed" (§5.1 已移除). */
const REMOVED: readonly string[] = ["peer_revoked", "peer_unknown", "unauthorized", "bundle_unknown_sender"];

/** Shared by the settings explanation and reads, which do not load the settings' labels. */
export function isRemovalRefusal(code: string | null): boolean {
  return code !== null && REMOVED.includes(code);
}
