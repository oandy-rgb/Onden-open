import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// 閱讀 on a phone: the feeds are the tabs of the page's top row, managing them
// sits behind its 「⋯」, and a date under 今天 or 昨天 is marked for the phone's
// stylesheet to hide.

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("../../lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../lib/api")>();
  return { ...mod, api: apiMock };
});

import RssReaderPanel from "./RssReaderPanel";
import { clearPhoneLayout, setPhoneLayout } from "../../test/phoneMedia";
import { noWorkspaceData } from "../../lib/api";
import { resetAppState } from "../../lib/appStore";
import { dateLabel } from "../../lib/timeLabels";

const OLD = "2026-01-05T12:00:00Z";
const item = (id: string, title: string, at: string) => ({
  id, title, source_id: "a", url: `https://example.com/${id}`, published_at: at, fetched_at: at, seen: false, excerpt: "",
});

describe("reading on a phone", () => {
  const now = new Date().toISOString();
  afterEach(clearPhoneLayout);
  beforeEach(() => {
    setPhoneLayout(true);
    resetAppState({ data: noWorkspaceData, online: true });
    apiMock.mockReset();
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/rss/sources")) {
        return { sources: [{ id: "a", title: "Alpha", unseen: 0, save_default: null }], total_unseen: 0, module_default: null };
      }
      if (path.startsWith("/api/rss/items")) return { items: [item("n", "New one", now), item("o", "Old one", OLD)], next_cursor: null };
      return {};
    });
  });

  const date = async (title: RegExp, at: string) =>
    within(await screen.findByRole("button", { name: title })).getByText(dateLabel(at, "short"), { exact: false });

  it("marks only the dates a day heading already says", async () => {
    render(<RssReaderPanel online onOpenNode={() => {}} />);
    expect(await date(/New one/, now)).toHaveClass("rss-item-date--headed");
    expect(await date(/Old one/, OLD)).not.toHaveClass("rss-item-date--headed");
  });

  it("puts the feeds in the page's top row, and managing them in its ⋯", async () => {
    render(<RssReaderPanel online onOpenNode={() => {}} />);
    expect(await screen.findByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "false");
    await userEvent.click(screen.getByRole("tab", { name: "Alpha" }));
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Manage feeds" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("starts another feed's list at its top", async () => {
    const { container } = render(<RssReaderPanel online onOpenNode={() => {}} />);
    await screen.findByRole("button", { name: /New one/ });
    const list = () => container.querySelector<HTMLElement>(".rss-item-list")!;
    list().scrollTop = 500;
    // On a phone the page itself scrolls, not the list: the reader is brought back to its top too.
    const toTop = vi.fn();
    container.querySelector<HTMLElement>(".rss-reader")!.scrollIntoView = toTop;
    await userEvent.click(await screen.findByRole("tab", { name: "Alpha" }));
    expect(list().scrollTop).toBe(0);
    expect(toTop).toHaveBeenCalledWith({ block: "start" });
  });
});
