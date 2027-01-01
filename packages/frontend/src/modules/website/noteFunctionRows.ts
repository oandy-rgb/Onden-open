import { createElement } from "react";
import { t } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { openModuleDialog } from "../../lib/moduleDialog";
import { loadedSpaces } from "../../lib/spaces";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";
import { publishBlocker } from "./publishBlocker";
import { isNote } from "@onden/markdown/contract";

const PublishNoteDialog = lazyWithReload(() => import("./PublishNoteDialog"), { floats: true });
const PublishedRow = lazyWithReload(() => import("./PublishedRow"));

/** The website's part of 「有關」: for a note in a space that publishes (it is on the site, or kept off and can be
 *  put back), and only for someone who may edit it. 「已發布到網站」 once the site has it (PublishedRow); the status
 *  and buttons open from the note's ⋯ (PublishNoteDialog). A hidden note or one in a space that does not publish gets none. */
export default function websiteNoteFunctionRows({ node, canEdit }: NoteFunctionEnv): NoteFunctionRow[] {
  return canEdit && isNote(node) && !publishBlocker(node, loadedSpaces())
    ? [{ id: "website", Entry: PublishedRow,
        action: { label: t("Site publishing"), run: () => openModuleDialog((close) => createElement(PublishNoteDialog, { nodeId: node.id, onClose: close })) } }] : [];
}
