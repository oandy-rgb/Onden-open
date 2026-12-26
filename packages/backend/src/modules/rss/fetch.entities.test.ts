import { describe, expect, it, vi } from "vitest";

const served = vi.hoisted(() => ({ xml: "" }));
vi.mock("../../services/safeFetch.js", () => ({ safeFetch: async () => ({ status: 200, text: served.xml, headers: new Headers() }) }));
const { fetchAndParseFeed } = await import("./fetch.js");

const feed = (doctype: string, title: string) =>
  `<?xml version="1.0"?>\n${doctype}\n<rss version="2.0"><channel><title>${title}</title><item><guid>1</guid><title>${title}</title></item></channel></rss>`;

describe("a feed that declares entities", () => {
  it.each([
    ["an external file", `<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]>`],
    ["an external address", `<!DOCTYPE rss [<!ENTITY x SYSTEM "http://169.254.169.254/">]>`],
    ["entities nested in each other", `<!DOCTYPE rss [<!ENTITY a "aaaaaaaaaa"><!ENTITY x "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>`],
  ])("%s is never expanded", async (_name, doctype) => {
    served.xml = feed(doctype, "&x;");
    const out = await fetchAndParseFeed("https://x.example/feed").then((f) => JSON.stringify(f), (e) => `refused: ${e.message}`);
    expect(out).not.toMatch(/root:|aaaaaaaaaa|169\.254/);
    expect(out).toMatch(/refused: |&x;/);
  });

  it("the same feed without a reference is read", async () => {
    served.xml = feed("", "plain");
    expect((await fetchAndParseFeed("https://x.example/feed")).title).toBe("plain");
  });
});
