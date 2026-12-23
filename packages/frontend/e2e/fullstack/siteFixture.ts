// Browser contexts share the stack's published site. Earlier notes would
// otherwise acquire more editions and enter every later ZIP and feed.
import { expect, test as base } from "@playwright/test";
import { createSpace, defaultSpaceId, H, setSpacePublishing } from "./helpers";

export type MakeSiteNote = (
  title: string, markdown: string, options?: { privateNote?: boolean; parentId?: string }
) => Promise<{ id: string; slug: string }>;

export const test = base.extend<{ makeSiteNote: MakeSiteNote; singlePublishingSpace: boolean }>({
  // Website journeys publish across spaces. The RSS probes share one.
  singlePublishingSpace: false,
  makeSiteNote: async ({ page, singlePublishingSpace }, use) => {
    const request = page.request;
    const spaces: string[] = [];
    const owned = new Set<string>();
    const publicSpace = async () => {
      if (singlePublishingSpace && spaces.length) return spaces[0];
      const id = await createSpace(request, `Site ${Date.now()}`);
      spaces.push(id); // register before enabling, even if the response is lost
      await setSpacePublishing(request, id, true);
      return id;
    };
    try {
      await use(async (title, markdown, { privateNote = false, parentId } = {}) => {
        if (parentId) expect(owned.has(parentId), "a child must belong to this test").toBe(true);
        const location = parentId ? { parent_id: parentId } : { space_id: privateNote ? await defaultSpaceId(request) : await publicSpace() };
        const res = await request.post("/api/nodes", { ...H, data: { ...location, title, markdown } });
        expect(res.ok(), `create ${title}`).toBeTruthy();
        const note = await res.json() as { id: string; slug: string };
        owned.add(note.id);
        return note;
      });
    } finally {
      // Attempt every switch even if an earlier one fails. Leave the default
      // space, unrelated notes and all snapshots untouched.
      const errors: unknown[] = [];
      for (const id of spaces) {
        try { await setSpacePublishing(request, id, false); }
        catch (error) { errors.push(error); }
      }
      expect(errors, "could not retire test spaces").toEqual([]);
      const site = await request.get("/api/site");
      expect(site.ok()).toBe(true);
      const { payload } = await site.json() as { payload: { nodes: { id: string }[] } };
      expect(payload.nodes.filter(n => owned.has(n.id)).map(n => n.id), "fixture still on the site").toEqual([]);
    }
  },
});

/** The site's left column draws the note tree only when some published note has a child. A spec that
 *  moves around by the tree adds one pair of its own, leaving the note under test as it is. */
export async function publishSomeHierarchy(makeSiteNote: MakeSiteNote): Promise<void> {
  const parent = await makeSiteNote(`Folder ${Date.now()}`, "。");
  await makeSiteNote(`Inside ${Date.now()}`, "。", { parentId: parent.id });
}
