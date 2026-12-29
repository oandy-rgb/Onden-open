// A review place as the page's address names it. Apart from reviewPlace.ts (which re-exports it) because the module's
// entry, in the boot JS, needs only this much.
import type { ModuleTarget } from "../types";

export type ReviewPlace =
  | { kind: "all" }
  | { kind: "status" }
  | { kind: "root"; id: string }
  | { kind: "tag"; id: string }
  | { kind: "untagged" };

export function formatPlace(place: ReviewPlace | null): string | null {
  if (!place) return null;
  return "id" in place ? `${place.kind}.${place.id}` : place.kind;
}

/** A home link or note command names the same destination in either pane. */
export function reviewTargetAddress(target: ModuleTarget): string {
  return formatPlace(target.rootId ? { kind: "root", id: target.rootId }
    : { kind: target.page === "status" ? "status" : "all" })!;
}
