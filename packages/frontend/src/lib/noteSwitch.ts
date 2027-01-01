// A module's note switch (FrontendModule.noteSwitch, 「當成技能」) for one note,
// outside React: whether it is on, and turning it on or off. The info panel's
// row (hooks/useNoteSwitch) and the note's ⋯ / ⌘K command that turns it on
// (modules/index NOTE_COMMANDS) both go through here.

import { functionBlocks, withoutBlockFunction } from "@onden/markdown/function-blocks";
import { MODULES } from "../modules";
import type { ContentNode, Tag } from "./api";
import { addToast } from "./appStore";
import { drafts, tagWriter, writeErrors } from "./data";
import { t } from "./i18n";
import { ensureModuleTagId } from "./ensureModuleTag";
import { nodeHasTag } from "./nodeTags";
import { moduleTagOf } from "./tagModules";

const markOf = (moduleId: string) => MODULES.find((mod) => mod.id === moduleId)?.noteSwitch?.mark;
const tagged = (node: ContentNode, moduleId: string, tags: readonly Tag[]) => {
  const tag = moduleTagOf(tags, moduleId);
  return !!tag && nodeHasTag(node, tag.id);
};
const marked = (node: ContentNode, moduleId: string) => {
  const mark = markOf(moduleId);
  return !!mark && functionBlocks(node.markdown ?? "", mark).length > 0;
};

/** Whether `node` takes part: it carries the module's inside tag, or its text the module's mark. */
export function noteSwitchOn(node: ContentNode, moduleId: string, tags: readonly Tag[]): boolean {
  return tagged(node, moduleId, tags) || marked(node, moduleId);
}

/** Turn the switch: add or remove the module's inside tag with the tag writer
 *  (saved or queued like any tag change; nothing here shows the tag), and off
 *  also takes the module's mark out of the text, as an edit of the note. True
 *  once the changes are accepted or durably queued; a refusal was reported by the writer. */
export async function setNoteSwitch(node: ContentNode, moduleId: string, next: boolean, tags: readonly Tag[]): Promise<boolean> {
  try {
    if (!next && marked(node, moduleId)) {
      const mark = markOf(moduleId)!;
      if ((await drafts.editText(node.id, (body) => withoutBlockFunction(body, mark))) !== "applied") return false;
      if (!tagged(node, moduleId, tags)) return true;
    }
    const tagId = next ? await ensureModuleTagId(moduleId) : moduleTagOf(tags, moduleId)?.id ?? null;
    if (!tagId) {
      if (next) addToast(t("Couldn't turn this on. Check Settings › Features."), "error");
      return false;
    }
    const result = next ? await tagWriter.apply(node.id, tagId) : await tagWriter.remove(node.id, tagId);
    if (result.status === "queued") addToast(writeErrors.queuedMessage(), "info");
    return true;
  } catch { return false; /* The writer already reported it. */ }
}
