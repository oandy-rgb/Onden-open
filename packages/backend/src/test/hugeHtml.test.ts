// A fetched article or a note being published can hold more elements under one parent than a call takes
// arguments: spreading them into `push`, `splice` or `Math.max` overflows the stack.

import { describe, expect, it } from "vitest";
import { pickArticleHtml } from "../modules/rss/articleExtract.js";
import { htmlToMarkdown } from "../modules/rss/htmlToMarkdown.js";
import { md2html } from "../modules/website/publishing/htmlUtils.js";

const MANY = 140_000;

describe("very many children of one element", () => {
  it("reads a table with very many rows", () => {
    const markdown = htmlToMarkdown(`<table>${"<tr><td>a</td></tr>".repeat(MANY)}</table>`);
    expect(markdown.split("\n").length).toBe(MANY + 1);
  }, 60_000);

  it("picks the article out of a page whose blocks hold very many elements", () => {
    const paragraph = "<p>Words of the article, long enough to count as its text, with a comma, and more.</p>";
    const links = `<div><a href="/x">go</a><span>${"<br>".repeat(MANY)}</span></div>`;
    expect(pickArticleHtml(`<html><body><article>${paragraph.repeat(20)}${links}</article></body></html>`)).toContain("Words of the article");
  }, 60_000);

  it("publishes a link to no page whose label has very many parts", () => {
    const html = md2html(`[${"`a` ".repeat(MANY)}](#onden-unresolved-wikilink)`);
    expect(html.match(/<code>/g)!.length).toBe(MANY);
  }, 120_000);
});
