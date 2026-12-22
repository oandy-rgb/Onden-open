// Access refused: the server said this account may not use the workspace, and it does so on purpose. That is NOT
// "offline": the session is valid and the server is reachable.
//   - "removed" (401 membership_removed): the account is no longer a member. Treating it as offline kept showing the
//     cached mirror of a workspace the person was removed from, indefinitely.
//   - "invite_required" (409): the email was invited but the person did not come through the invite link, so every
//     request is refused until they do.
//
// api() reports every such refusal here; the app owns the response (wipe the
// local mirror, replace the workspace with a notice). One listener keeps
// api.ts free of app-state imports.

export type AccessRefusal = "removed" | "invite_required";
type Listener = (why: AccessRefusal) => void;
let listener: Listener | null = null;
let refused: AccessRefusal | null = null;

/** Register the app's handler. Returns an unsubscribe. */
export function onAccessRevoked(next: Listener): () => void {
  listener = next;
  if (refused) next(refused);
  return () => { if (listener === next) listener = null; };
}

/** Called by api() for a refusal that closes the workspace to this account. */
export function notifyAccessRevoked(why: AccessRefusal): void {
  if (refused) return;
  refused = why;
  listener?.(why);
}

/** What a refusal means for access, or null for any other (a 401 that only says "not signed in" is not one). */
export function accessRefusalOf(status: number, code: string | undefined): AccessRefusal | null {
  if (status === 401 && code === "membership_removed") return "removed";
  if (status === 409 && code === "invite_required") return "invite_required";
  return null;
}
