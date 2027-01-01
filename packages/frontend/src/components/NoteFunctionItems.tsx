import type { ContentNode } from "../lib/api";
import { useNoteFunctionActions } from "../hooks/useNoteFunctions";
import type { NoteCommand, NoteFunctionNav } from "../modules";
import { MenuItem, MenuSeparator } from "./ui";
import "./infoFunctions";

export type NoteFunctionItemsProps = {
  node: ContentNode;
  /** Where an action can lead. */
  nav: NoteFunctionNav;
  /** Runs a module's command on the note. */
  run: (command: NoteCommand) => void;
};

/** What the modules offer to do with this note: a group of its ⋯ (`sheet`: the phone's), nothing where they offer nothing.
 *  What there is to see about the note is in 「有關」 (NoteMargin), not here. */
export function NoteFunctionItems({ node, nav, run, sheet }: NoteFunctionItemsProps & { sheet?: boolean }) {
  const actions = useNoteFunctionActions(node, nav, run);
  if (!actions.length) return null;
  const items = actions.map((action) => <MenuItem key={action.id} title={action.hint} onSelect={action.run}>{action.label}</MenuItem>);
  return sheet ? <div className="note-sheet-group">{items}</div> : <><MenuSeparator />{items}</>;
}
