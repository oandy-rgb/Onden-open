// 「放回樹上」 for a note the person hid (lib/hiddenFromTree), which also says when the note still does not show
// because something above it is hidden too. The note's ⋯ and the space page's list both do it through here.

import { addToast, getNodes, getTags } from "../lib/appStore";
import { hiddenAncestry } from "../lib/featureNotes";
import { hiddenNoteIds, setHiddenFromTree } from "../lib/hiddenFromTree";
import { t } from "../lib/i18n";
import { nodeIndexOf } from "../lib/nodeIndex";
import { displayTitle } from "../lib/noteLabel";

export function putBackOnTree(noteId: string): void {
  setHiddenFromTree(noteId, false);
  const notes = nodeIndexOf(getNodes());
  const note = notes.get(noteId);
  const under = note && hiddenAncestry(getNodes(), getTags(), hiddenNoteIds())(note);
  const above = under ? notes.get(under) : undefined;
  if (above) addToast(t("“{title}” above it is still hidden, so it does not show yet.", { title: displayTitle(above.title) }), "info");
}
