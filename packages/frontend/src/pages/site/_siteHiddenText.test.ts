// The site's one-line outputs never carry what the writer hides (@onden/markdown readerMarkdown): the RSS item's
// description and the site description taken from the home note. (The pages, their description, the feed's full
// text and the search index are drawn from the published payload, which the backend freezes without it.)
import { describe, expect, it } from "vitest";
import { feedSummary } from "../../lib/siteFeed";
import { siteDescription } from "../../components/siteFrame/siteModel";

const markdown = "owner:: SECRETKEY\n<!--\n\nSECRETBLOCK\n-->\nShown <!-- SECRETINLINE --> words.";

describe("hidden text in the site's summaries", () => {
  it("RSS item description", () => {
    expect(feedSummary({ title: "Post", markdown })).toBe("Shown words.");
  });
  it("site description from the home note", () => {
    const node = { id: "h", node_type: "content", title: "Home", slug: "home", markdown };
    expect(siteDescription({ site: {}, nodes: [node], homeNodeId: "h" } as unknown as Parameters<typeof siteDescription>[0])).toBe("Shown words.");
  });
});
