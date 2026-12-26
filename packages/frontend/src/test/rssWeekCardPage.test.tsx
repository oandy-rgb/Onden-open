import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { excerptBlock, excerptBlockSpans } from "@onden/markdown";
import RssWeekCard from "../modules/rss/RssWeekCard";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { replaceAllAnchors } from "../lib/blockAnchorStore";
import { setLocalePref } from "../lib/i18n";

afterEach(() => { cleanup(); setLocalePref("en"); });

it("says a PDF mark's page in the app's language, whatever words an older mark stored", async () => {
  const markdown = excerptBlock({ exact: "a marked sentence" }, { title: "Paper", url: "/api/media/p.pdf", feed: "第 3 頁", page: 3 });
  replaceAllAnchors(excerptBlockSpans(markdown).map((s) => ({ anchor_id: "a", note_id: "n", ...s, status: "valid" as const, candidate_from: null, candidate_to: null, quote: markdown.slice(s.from, s.to) })), ["n"]);
  resetAppState({ data: { ...noWorkspaceData, nodes: [{ id: "n", title: "Paper", node_type: "content", markdown, updated_at: "2026-12-23T10:00:00Z" } as unknown as ContentNode] } });
  await act(async () => { render(<RssWeekCard today="2026-12-24" destination={{ spaceId: "s" } as never} onOpenDraft={() => {}} />); });
  expect(screen.getByText("Page 3")).toBeTruthy();
});
