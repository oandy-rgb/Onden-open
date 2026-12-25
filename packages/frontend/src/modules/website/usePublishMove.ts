// Moving notes that are marked for the site into a space that publishes: the
// action behind the publish dialog's "left out" list. Nothing moves until `move()` is called, after `ask()` has shown
// every note that goes and who gains access (spaces.md: a move takes the notes
// under it along and changes who can read them).
import { useState } from "react";
import { addToast } from "../../lib/appStore";
import { writeErrors } from "../../lib/data";
import { useCapabilities } from "../../lib/capabilities";
import { moveToSpace } from "../../lib/moveToSpace";
import { spaceApi, spaceLabel, useSpaces, type MovePreviewNumericEpoch, type Space } from "../../lib/spaces";

/** A note to move. */
export type MoveCandidate = { nodeId: string };

/** What moving the candidates does: the server moves a note with everything
 *  under it, so only the topmost candidates (`top`) are moved and `notes` is
 *  everything that goes with them. */
export type MovePlan = {
  top: string[];
  notes: MovePreviewNumericEpoch["moved"];
  gain: MovePreviewNumericEpoch["gain"];
  lose: MovePreviewNumericEpoch["lose"];
};

async function planMove(candidates: readonly MoveCandidate[], spaceId: string): Promise<MovePlan> {
  const tops = new Map<string, MovePreviewNumericEpoch>();
  const under = (preview: MovePreviewNumericEpoch, id: string) => preview.moved.some((n) => n.id === id);
  for (const { nodeId } of candidates) {
    if ([...tops.values()].some((preview) => under(preview, nodeId))) continue;
    const preview = await spaceApi.previewMove(nodeId, spaceId);
    for (const id of tops.keys()) if (under(preview, id)) tops.delete(id);
    tops.set(nodeId, preview);
  }
  const union = <T extends { id: string }>(pick: (p: MovePreviewNumericEpoch) => T[]) =>
    [...new Map([...tops.values()].flatMap(pick).map((item) => [item.id, item])).values()];
  return { top: [...tops.keys()], notes: union((p) => p.moved), gain: union((p) => p.gain), lose: union((p) => p.lose) };
}

/** Whether two plans move the same notes and change sight for the same people. */
function sameEffect(a: MovePlan, b: MovePlan): boolean {
  const key = (plan: MovePlan) => [plan.notes, plan.gain, plan.lose].map((list) => list.map((x) => x.id).sort().join()).join("|");
  return key(a) === key(b);
}

export function usePublishMove(candidates: readonly MoveCandidate[], online: boolean, onMoved: () => void) {
  const { spaces } = useSpaces(online);
  const caps = useCapabilities(online);
  const [plan, setPlan] = useState<MovePlan | null>(null);
  /** The effect changed after it was shown: said in the confirmation. */
  const [changed, setChanged] = useState(false);
  const [working, setWorking] = useState(false);

  // A space that publishes and that I can write in; the default one ("Everyone")
  // first, as it is where a site's notes usually live.
  const destination: Space | undefined = spaces
    .filter((s) => s.kind === "shared" && s.capabilities.publish === true && caps.canMoveInto(s))
    .sort((a, b) => Number(b.is_default) - Number(a.is_default))[0];

  /** Look at what would move and who would see it; the confirmation is shown from `plan`. */
  async function ask() {
    if (!destination || candidates.length === 0) return;
    setWorking(true);
    try {
      setChanged(false);
      setPlan(await planMove(candidates, destination.id));
    } catch (error) { writeErrors.report(error, addToast); }
    finally { setWorking(false); }
  }

  /** Moves only what the person saw: looks again first, and asks again if that differs. */
  async function move() {
    if (!destination || !plan) return;
    setWorking(true);
    try {
      let now: MovePlan;
      try { now = await planMove(candidates, destination.id); }
      catch (error) { writeErrors.report(error, addToast); return; }
      if (!sameEffect(plan, now)) {
        setChanged(true);
        setPlan(now);
        return;
      }
      const { moved } = await moveToSpace(now.top, destination.id);
      setPlan(null);
      if (moved > 0) onMoved();
    } finally { setWorking(false); }
  }

  return {
    destination, destinationName: destination ? spaceLabel(destination) : "",
    plan, changed, working, ask, move, cancel: () => setPlan(null),
  };
}
