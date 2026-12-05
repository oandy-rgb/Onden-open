// The caller's spaces as this page knows them (docs/architecture/spaces.md): the list, whether it is known, and
// whether the server has answered. Memory only, no reading or saving: lib/data/spaceList fills it (from the server, or
// from this device's kept copy), and everyone else reads it here or through lib/spaces. It imports no value from
// lib/data (the Space type is declared in lib/spaces and imported type-only), so the data layer and lib/dayNode can
// use it without a cycle through the data layer's entry.

import type { Space } from "./spaces";
import { registerModuleState } from "./moduleState";

export type { Space };

/** `loaded`: the list is known — the server's answer, or the copy of it this
 *  device kept (restoreSpaces). False only before either is in. */
export type SpacesState = { spaces: Space[]; loaded: boolean };

let state: SpacesState = { spaces: [], loaded: false };
const listeners = new Set<() => void>();
/** The server answered the spaces request on this page (not only the kept copy). */
let heardServer = false;

export const spacesNow = (): SpacesState => state;

export function subscribeSpaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Take a list as known; `fromServer` when the server said it (not the kept copy). */
export function publishSpaces(spaces: Space[], { fromServer }: { fromServer: boolean }): void {
  if (fromServer) heardServer = true;
  state = { spaces, loaded: true };
  for (const l of listeners) l();
}

/** Whether the server has answered the spaces request on this page (the list
 *  may still be known from the kept copy without it). */
export function spacesHeardFromServer(): boolean {
  return heardServer;
}

/** The caller's personal space id, once the spaces are known — from the server
 *  or this device's kept copy (else null: a device that never heard the server). */
export function personalSpaceId(): string | null {
  return state.spaces.find((space) => space.kind === "personal")?.id ?? null;
}

/** The caller's spaces as last known (empty until restoreSpaces or refreshSpaces fills them). */
export function loadedSpaces(): readonly Space[] {
  return state.spaces;
}

/** For tests: forget the list (lib/data/spaceList resetSpacesForTest also forgets what it is waiting on). */
export function forgetSpaces(): void {
  state = { spaces: [], loaded: false };
  heardServer = false;
}

registerModuleState({ name: "spaces", scope: "workspace", clear: forgetSpaces });
