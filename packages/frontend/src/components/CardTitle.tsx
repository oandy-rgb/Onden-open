import type { Ref } from "react";
import { useFieldDraft } from "../hooks/useFieldDraft";
import { isEnterKey } from "../lib/keys";
import { TextField } from "./ui";

type Rename = (nodeId: string, title: string) => void;

/** A card's title box. Its own component so that whatever takes the box away (the board zooming out to titles
 *  only, the board closing) unmounts its draft, which hands off the typed title (useFieldDraft; also on page
 *  hide). An emptied title is not a rename: the box shows the note's title again. */
export function CardTitle({ nodeId, title, rename, ref }: { nodeId: string; title: string; rename: Rename; ref: Ref<HTMLInputElement> }) {
  const draft = useFieldDraft<Rename>({
    target: rename, targetKey: nodeId, committed: title,
    commit: (to, text) => { if (text.trim()) to(nodeId, text.trim()); },
  });
  return (
    <TextField
      ref={ref}
      className="card-node-title-input nodrag nopan"
      value={draft.text}
      onChange={e => draft.edit(e.target.value)}
      onBlur={() => void draft.flush()}
      onKeyDown={e => { e.stopPropagation(); if (isEnterKey(e)) e.currentTarget.blur(); }}
      onMouseDown={e => e.stopPropagation()}
    />
  );
}
