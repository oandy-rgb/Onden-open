// Where inside the review page the person is: all cards, the status page, or the cards of one group.
// Kept in the page's address (lib/moduleAddress, `?view=review&m=…`) so a reload and Back keep it.
// A group is not an object: it is a note (its subtree) or a tag that already exists, or the cards under no tag.
// A 範圍 (scope: what the page's queue, count and status cover) is a ReviewPlace other than `status`; `all` is the default.

import { UUID_SOURCE } from "@onden/markdown";
import type { ModuleTarget } from "../types";

export type ReviewPlace =
  | { kind: "all" }
  | { kind: "status" }
  | { kind: "root"; id: string }
  | { kind: "tag"; id: string }
  | { kind: "untagged" };

/** The group a 「練這組」 button opens: a row of GET /api/review/groups (id null = no tag). */
export const placeOfGroup = (by: "tag" | "note", id: string | null): ReviewPlace =>
  by === "note" ? { kind: "root", id: id! } : id === null ? { kind: "untagged" } : { kind: "tag", id };

export type ReviewScope = Exclude<ReviewPlace, { kind: "status" }>;
export const isScope = (place: ReviewPlace | null): place is ReviewScope => place !== null && place.kind !== "status";

export function formatPlace(place: ReviewPlace | null): string | null {
  if (!place) return null;
  return "id" in place ? `${place.kind}.${place.id}` : place.kind;
}

/** A home link or note command names the same destination in either pane. */
export function reviewTargetAddress(target: ModuleTarget): string {
  return formatPlace(target.rootId ? { kind: "root", id: target.rootId }
    : { kind: target.page === "status" ? "status" : "all" })!;
}

/** The query string the review reads (queue, stats, status) take for a scope: the ONE place a scope becomes a request. */
export function scopeQuery(scope: ReviewScope): string {
  switch (scope.kind) {
    case "all": return "";
    case "untagged": return "?untagged=true";
    case "tag": return `?tag_id=${encodeURIComponent(scope.id)}`;
    case "root": return `?root=${encodeURIComponent(scope.id)}`;
  }
}

export function parsePlace(address: string | null): ReviewPlace | null {
  if (address === "all" || address === "status" || address === "untagged") return { kind: address };
  const match = new RegExp(`^(root|tag)\\.(${UUID_SOURCE})$`, "i").exec(address ?? "");
  return match ? { kind: match[1] as "root" | "tag", id: match[2]! } : null;
}
