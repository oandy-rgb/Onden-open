// Open a tag's page at its field settings, from anywhere (a note's tag card's
// 「編輯 #X 的欄位 →」). The caller still opens the tag the usual way; this
// only tells the tag page (SchemaLens) to start with its fields editor open.
// A page mounting for the tag takes the request; a page already showing it
// hears the event.

const EVENT = "onden:open-tag-fields";
let pendingTagId: string | null = null;

/** Ask the tag page for `tagId` to open its field settings. Call it right
 *  before opening the tag. */
export function requestTagFields(tagId: string): void {
  pendingTagId = tagId;
  window.dispatchEvent(new Event(EVENT));
}

/** Only the active page listens. A request may precede mounting the tag
 * (switching away from a saved view), or arrive with the page already open. */
export function onTagFieldsRequest(tagId: string, open: () => void): () => void {
  const handler = () => {
    if (pendingTagId !== tagId) return;
    pendingTagId = null;
    open();
  };
  window.addEventListener(EVENT, handler);
  handler();
  return () => window.removeEventListener(EVENT, handler);
}
