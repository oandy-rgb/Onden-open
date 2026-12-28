// @vitest-environment jsdom
// An embed drawn while the renderer of another is still loading (lib/embedDom.ts mountNoteText) waits for it. MarkdownRenderer, embedDom and
// markdownSurfaces import each other in a ring, and a second import of one made before the first is done may be handed the module half made.
import "./helpers/offlineNetwork";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MarkdownRenderer from "../components/MarkdownRenderer";
import type { ContentNode } from "../lib/api";

/** markdownSurfaces stops while it loads, after the imports of it that lead back to its loader. */
const gate = vi.hoisted(() => {
  const at = () => { let done = () => undefined as void; const when = new Promise<void>((resolve) => { done = resolve; }); return { when, done: () => done() }; };
  const [reached, opened] = [at(), at()];
  return { reached: reached.done, loading: reached.when, open: opened.done, opened: opened.when };
});
vi.mock("../hooks/useShellFeature", async (original) => { gate.reached(); await gate.opened; return original(); });

it("each embed waits until the renderer is loaded, then shows its text", async () => {
  const failed: unknown[] = [];
  const note = (e: ErrorEvent) => { failed.push(e.error); e.preventDefault(); };
  window.addEventListener("error", note);
  const nodes = ["one", "two"].map((t) => ({ id: t, slug: t, title: t, markdown: `text ${t}`, node_type: "content" }) as unknown as ContentNode);
  const first = render(<MarkdownRenderer nodes={nodes} onNavigate={() => undefined}>{"![[one]]"}</MarkdownRenderer>).container;
  await gate.loading;
  const second = render(<MarkdownRenderer nodes={nodes} onNavigate={() => undefined}>{"![[two]]"}</MarkdownRenderer>).container;
  await vi.waitFor(() => expect(second.querySelector(".md-transclusion-body")).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 100));
  gate.open();
  await vi.waitFor(() => expect([first.textContent, second.textContent]).toEqual([expect.stringContaining("text one"), expect.stringContaining("text two")]));
  expect(failed).toEqual([]);
  window.removeEventListener("error", note);
});
