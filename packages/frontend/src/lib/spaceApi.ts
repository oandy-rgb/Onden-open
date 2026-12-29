// What a person does with spaces from a screen: the reads and writes behind Settings and 移動到空間. Apart from
// lib/spaces.ts (the space list the shell reads) so that only those screens load it.
import type { MovePreview, SpaceDeletePreview, SpaceOverview } from "@onden/contract";
import { reads, spaceWriter } from "./data";
import type { SpaceMember, MovePreviewNumericEpoch } from "./spaces";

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
