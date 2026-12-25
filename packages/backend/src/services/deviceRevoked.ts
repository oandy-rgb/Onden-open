// The one announcement that a device was removed (services/peerAdmission.ts revokeDevice), for what holds something open for it in this process: a live-editing
// room (modules/collab/rooms.ts). A listener is called inside the removal's transaction and acts once it commits (spine/txHooks afterCommit).

type Listener = (workspaceId: string, peerNode: string) => void;
const listeners = new Set<Listener>();

/** Returns the function that stops listening. */
export function onDeviceRevoked(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Called inside the removal's transaction. */
export function announceDeviceRevoked(workspaceId: string, peerNode: string): void {
  for (const listener of listeners) listener(workspaceId, peerNode);
}
