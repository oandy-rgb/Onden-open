// Spaces on the client (docs/architecture/spaces.md).
//
// Every note lives in one space; the space's members decide who can read and
// write it. This module fetches the caller's spaces once (and again after a
// change), and wraps the space and move endpoints.
//
// The list itself is lib/spacesState; lib/data/spaceList fills it. It is also kept in this account's local copy (lib/data localCopy.spaces,
// the same database as the notes' offline copy): every server answer is written
// there, and a start reads it back first (restoreSpaces, from the boot), so the
// personal space is known offline and before the server answers. "Not known"
// is left only for a device that has never heard the server (new device,
// cleared data, a copy whose schema version changed). Callers that would
// write somewhere on the strength of the personal space — today's note, the
// 任務 note, quick-add — refuse then instead of guessing (lib/data/dayNotes.ts).

import { useEffect, useSyncExternalStore } from "react";

import { t } from "./i18n";
import { noteMembershipEpoch, refreshSpaces, reads, resetSpacesForTest, spaceWriter } from "./data";
import { personalSpaceId, loadedSpaces, spacesHeardFromServer, spacesNow, subscribeSpaces, type SpacesState } from "./spacesState";
import type { MovePreview, SpaceCapability, SpaceDeletePreview, SpaceKind, SpaceOverview, SpacePermission } from "@onden/contract";

export { loadedSpaces, personalSpaceId, spacesHeardFromServer };
export { noteMembershipEpoch, refreshSpaces, resetSpacesForTest };
/** 可看 / 可編輯 (backend spine/spaceAccess.ts SPACE_PERMISSIONS). No row = not in the space. */
export type Space = {
  id: string;
  name: string;
  kind: SpaceKind;
  is_default: boolean;
  owner_actor_id: string | null;
  capabilities: Partial<Record<SpaceCapability, boolean>>;
  /** My permission here; null for a shared space the owner manages without being in it. */
  permission: SpacePermission | null;
  /** I may change this space's members and switches (the owner; a person in their own personal space). */
  can_manage: boolean;
};
export type SpaceMember = { id: string; name: string; type: "human" | "agent"; permission: SpacePermission };
/** MovePreview as the app holds it: the wire sends the epoch as a digit string
 *  (a Postgres bigint); spaceApi.previewMove turns it into a number, like the sync delta's. */
export type MovePreviewNumericEpoch = Omit<MovePreview, "membership_epoch"> & { membership_epoch: number };

// The owner flag is not kept here: lib/capabilities.ts reads it from the
// bootstrap (actor_is_owner), the one source.
/** The caller's spaces; loads them the first time, and when `online` turns on. */
export function useSpaces(online: boolean): SpacesState {
  const snapshot = useSyncExternalStore(subscribeSpaces, spacesNow);
  useEffect(() => { if (online) void refreshSpaces(); }, [online]);
  return snapshot;
}

/** How a space is named to people: a personal space is "Only me", the
 *  default shared space is "Everyone"; others by their own name. */
export function spaceLabel(space: Pick<Space, "kind" | "is_default" | "name">): string {
  if (space.kind === "personal") return t("Only me");
  if (space.is_default) return t("Everyone");
  return space.name;
}

export const spaceApi = {
  create: (...args: Parameters<typeof spaceWriter.create>) => spaceWriter.create(...args),
  update: (...args: Parameters<typeof spaceWriter.update>) => spaceWriter.update(...args),
  deletePreview: (id: string) => reads.people.spaceDeletePreview<SpaceDeletePreview>(id),
  /** `expectedDeletedIds`: SpaceDeletePreview.deleted_ids, required for
   *  "purge" — the server refuses (409 plan_changed) if they changed since. */
  remove: (...args: Parameters<typeof spaceWriter.remove>) => spaceWriter.remove(...args),
  members: (id: string) => reads.people.spaceMembers<SpaceMember>(id).then((r) => r.members),
  /** `null` takes the person out of the space. */
  setMember: (...args: Parameters<typeof spaceWriter.setMember>) => spaceWriter.setMember(...args),
  overview: () => reads.people.spaceOverview<SpaceOverview>(),
  previewMove: (nodeId: string, toSpaceId: string) =>
    reads.people.moveToSpacePreview<MovePreview>(nodeId, toSpaceId)
      .then((preview): MovePreviewNumericEpoch => ({ ...preview, membership_epoch: Number(preview.membership_epoch) })),
  move: (...args: Parameters<typeof spaceWriter.moveNote>) => spaceWriter.moveNote(...args),
};
