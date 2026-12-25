// A push larger than one request may carry goes in SEVERAL REQUESTS. This file is the only place that knows it: the sender asks for the requests of its pages, the
// receiver hands each request's pages in and is given the whole push with the last one. The pages are the bundle's own (a unit past a page's limit is already in
// pieces: spine/bundlePieces.ts), so a request is only a group of them.
//
//   for (const request of pushRequests(pages, maxBytes)) await send(request);   // sender: every request but the last says `more`
//   if (more) await keepPushPages(workspaceId, pages);                          // receiver: the pages wait in the inbox, nothing is taken
//   else whole = await wholePush(workspaceId, sender, pages);                   // receiver: every page of the push, taken as one that came in one request
//
// What waits is in the inbox (spine/stampedInbox.ts), marked `more`: the same limits (a page, the whole bundle) hold, this node answers other exchanges `peer_busy`
// meanwhile, and what this node holds does not move. A push that stops between two requests is not resumed: its sender sends the whole bundle again (which may have
// changed), and what waited is dropped then (spine/stampedImport.ts dropUnfinishedPush), or by the inbox's runner after it heard nothing for its wait.
import { headerOf, type WirePage } from "./bundlePieces.js";
import { withEventTransaction } from "./eventTransaction.js";
import { inboxRowNumbers, lockInboxHeader, putInboxPage, readInboxPage } from "./stampedInbox.js";

/** What a request's body takes besides its pages (the turn codes, the words around the list), with room to spare. */
const AROUND_PAGES = 1024;

/** The pages of a push in the requests that carry them, in order: as many to a request as fit `maxBytes` of body. A page that does not fit alone has a request of its
 *  own, which the sender then finds too large. Every request but the last says `more`. */
export function pushRequests(pages: readonly WirePage[], maxBytes: number): { pages: WirePage[]; more?: true }[] {
  const groups: WirePage[][] = [[]];
  let bytes = 0;
  for (const page of pages) {
    const size = new TextEncoder().encode(JSON.stringify(page)).length + 1;
    if (groups.at(-1)!.length && bytes + size > maxBytes - AROUND_PAGES) { groups.push([]); bytes = 0; }
    groups.at(-1)!.push(page);
    bytes += size;
  }
  return groups.map((group, i) => (i < groups.length - 1 ? { pages: group, more: true } : { pages: group }));
}

/** The pages of a request that is not the push's last, into the inbox; the caller has checked they are of the asking device's bundle. Refused as the inbox refuses a
 *  page (`peer_busy` leaves another bundle alone). */
export async function keepPushPages(workspaceId: string, pages: readonly WirePage[]): Promise<void> {
  for (const page of pages) await withEventTransaction(workspaceId, () => putInboxPage(workspaceId, page, true, true));
}

/** With a push's last request: every page of the push, those that wait in the inbox from earlier requests and these (only these for a push in one request). The caller
 *  takes them as one bundle (receiveChangeBundle, which finds those that wait already there), which refuses them when one is missing. */
export async function wholePush(workspaceId: string, sender: string, last: readonly WirePage[]): Promise<WirePage[]> {
  return withEventTransaction(workspaceId, async () => {
    const held = await lockInboxHeader(workspaceId);
    if (!held?.more || held.bundle.sender !== sender || !last[0]) return [...last];
    // the last pages go into the inbox too, which says whether they are of the bundle that waits; all come out under one header
    for (const page of last) await putInboxPage(workspaceId, page, true, true);
    const header = headerOf(last[0]);
    const pages: WirePage[] = [];
    for (const n of await inboxRowNumbers(workspaceId, "page")) pages.push(await readInboxPage(workspaceId, header, n));
    return pages;
  });
}
