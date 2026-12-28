import type { ReactNode } from "react";
import type { ContentNode } from "../lib/api";
import type { LiveEvent } from "../lib/liveEvent";
import { useT } from "../lib/i18n";
import { dayLabel, timeLabel } from "../lib/timeLabels";
import { Pressable } from "./ui";

/** The head line of an inbox conflict item: which note, what about (屬性衝突才有 `keyLabel`),
 *  when, and optional trailing controls (the dismiss button). Shared by the property and body conflict lists. */
export default function ConflictItemHead({ event, node, onOpenNode, keyLabel, children }: {
  event: LiveEvent;
  node: ContentNode | undefined;
  onOpenNode: (id: string) => void;
  keyLabel?: string;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="conflict-item-head">
      <Pressable className="conflict-item-node" onClick={() => node && onOpenNode(node.id)} title={t("Open node")} disabled={!node}>
        {node?.title ?? t("(deleted note)")}
      </Pressable>
      {keyLabel !== undefined && <span className="conflict-item-key">{keyLabel}</span>}
      <time className="conflict-item-time">{`${dayLabel(event.created_at)} ${timeLabel(event.created_at)}`}</time>
      {children}
    </div>
  );
}
