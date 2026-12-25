import { useSyncExternalStore } from "react";
// Direct import: through the index Rollup warns of a cross-chunk cycle (lib/data/index.ts re-exports sync.ts).
// eslint-disable-next-line onden/module-entry
import { recovery } from "../lib/data/sync";
import { targetsEntity } from "../lib/pendingWriteTargets";
import { useT } from "../lib/i18n";

/** A note with words that are only in recovery says so itself: the panel may be folded to its count. A line of the
 *  note's heading, not of the top bar: a phone's top bar has no room for it beside 「重試儲存」. */
export default function NoteRecoveryMark({ nodeId }: { nodeId: string }) {
  const t = useT();
  const lost = useSyncExternalStore(recovery.subscribe, recovery.list, recovery.list);
  if (!lost.some((write) => write.text && targetsEntity(write, "node", nodeId))) return null;
  return <div className="obsidian-save-state note-recovery-mark">{t("Words in recovery")}</div>;
}
