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
import { UNNAMED_PERSONAL_SPACE } from "@onden/markdown/contract";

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
  /** I am in it and nobody else is. Absent from an older server, or a list this device kept before it said so. */
  only_me?: boolean;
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

/** Whether the viewer is the only one in the space: its members, not its kind. Without the server's word
 *  (`only_me` absent) a personal space is the one that has only its owner. */
export function isOnlyMe(space: Pick<Space, "kind" | "only_me">): boolean {
  return space.only_me ?? space.kind === "personal";
}

/** Nobody but the viewer can see what is in the space: only they are in it, and it is not published to the website.
 *  What the lock and every 「只有你」 sentence ask; the name (spaceLabel) asks only who is in it. */
export function isSeenOnlyByMe(space: Pick<Space, "kind" | "only_me" | "capabilities">): boolean {
  return isOnlyMe(space) && space.capabilities.publish !== true;
}

/** Whether a personal space still has the name the database made it with, i.e. nobody has named it. */
export function isUnnamedPersonal(space: Pick<Space, "kind" | "name">): boolean {
  return space.kind === "personal" && space.name === UNNAMED_PERSONAL_SPACE;
}

/** How a space is named to people: the default shared space is "Everyone", an unnamed personal space is
 *  "Only me" while that is true and "My space" once somebody else is in it; others by their own name. */
export function spaceLabel(space: Pick<Space, "kind" | "is_default" | "name" | "only_me">): string {
  if (isUnnamedPersonal(space)) return isOnlyMe(space) ? t("Only me") : t("My space");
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
