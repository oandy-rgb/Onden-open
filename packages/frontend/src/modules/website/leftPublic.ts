// What turning Website off leaves behind: the published site stays public (LeftPublic).
import type { LeftPublic } from "../types";
import { addToast } from "../../lib/appStore";
import { reads, writeErrors } from "../../lib/data";
import { makeWebsiteWriter } from "./websiteWriter";

const website: LeftPublic = {
  question: "Take the website down too?", takeDownLabel: "Take it down and turn off", keepLabel: "Turn off, keep it public",
  takeDown: async () => {
    const { edition } = await reads.modules.website.siteUp().catch((error: unknown) => { writeErrors.report(error, addToast); throw error; });
    if (edition) await makeWebsiteWriter().takeSiteDown(edition);
  },
};

/** Not knowing whether there is a site is asked about too: one left public by mistake is the worse of the two. */
export async function leftPublic(): Promise<LeftPublic | null> {
  return await reads.modules.website.siteUp().then((r) => r.edition !== null, () => true) ? website : null;
}
