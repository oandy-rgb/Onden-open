import { Globe } from "lucide-react";
import { t } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { loadedSpaces } from "../../lib/spaces";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";
import { publishBlocker } from "./publishBlocker";
import { isNote } from "@onden/markdown/contract";

const PublishNoteRow = lazyWithReload(() => import("./PublishNoteRow"));
const PublishedLine = lazyWithReload(() => import("./PublishedLine"));

/** The website's part of 「有關」: for a note in a space that publishes (it is on the site, or kept off and can be
 *  put back), and only for someone who may edit it. 「已發布到網站」 once the site has it (PublishedLine); the status
 *  and buttons are under the ＋ (PublishNoteRow). A hidden note or one in a space that does not publish gets none. */
export default function websiteNoteFunctionRows({ node, canEdit }: NoteFunctionEnv): NoteFunctionRow[] {
  return canEdit && isNote(node) && !publishBlocker(node, loadedSpaces())
    ? [{ id: "website", Icon: Globe, name: t("Website"), related: true, status: "", Line: PublishedLine, Custom: PublishNoteRow }] : [];
}
