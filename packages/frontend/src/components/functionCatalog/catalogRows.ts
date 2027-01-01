import type { ContentNode, Tag } from "../../lib/api";
import { t } from "../../lib/i18n";
import { setNoteSwitch } from "../../lib/noteSwitch";
import { functionCatalog } from "../../lib/tagFunctions";
import { functionModule } from "../../lib/tagModules";
import { nodeHasTagModule } from "../../lib/tagAbilities";
import { MODULES, type ModuleFilter, type NoteFunctionRow } from "../../modules";

/** The function catalog's part of a note's ⋯ (lib/tagFunctions): each function the
 *  note does not have yet, as an item that puts the function's tag on this note
 *  (the catalog's one sentence is its hint). Left out: a module that already has a
 *  row of its own above (`withRows`), one with its own switch (技能), the task
 *  switches (they belong to a tag), and a module that is not imported. Loaded
 *  with the rest of those files, so it is not in the first load. */
export function catalogRows(node: ContentNode, tags: readonly Tag[], isImported: ModuleFilter, withRows: ReadonlySet<string>): NoteFunctionRow[] {
  return functionCatalog().flatMap((fn): NoteFunctionRow[] => {
    const moduleId = functionModule(fn);
    const mod = MODULES.find((m) => m.id === moduleId);
    if (fn.switchOnly || !mod || mod.noteSwitch || !isImported(moduleId) || withRows.has(moduleId) || nodeHasTagModule(node, [...tags], fn.id)) return [];
    return [{
      id: `function:${fn.id}`, hint: t(fn.description),
      action: { label: t("Put on {name}", { name: t(fn.title) }), run: () => { void setNoteSwitch(node, moduleId, true, tags); } },
    }];
  });
}
