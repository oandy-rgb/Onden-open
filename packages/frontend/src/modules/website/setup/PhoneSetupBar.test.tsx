import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { defaultDesign } from "@onden/site";
import AdvancedSection from "./AdvancedSection";
import SiteSetupScreen from "./SiteSetupScreen";
import type { SiteSetupState } from "./useSiteSetup";

const phone = vi.hoisted(() => ({ on: true }));
vi.mock("../../../hooks/useIsMobile", async (original) => ({
  ...(await original<typeof import("../../../hooks/useIsMobile")>()),
  useIsMobile: () => phone.on,
}));

const design = defaultDesign();

function site(url: string | null = null): SiteSetupState {
  return {
    design, base: null, online: true, previewStatus: "loading", sampleNote: null, sampleTag: null,
    change: vi.fn(), save: { status: "idle", retry: vi.fn() },
    publish: { pending: null, loading: false, status: "idle", url, start: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), include: vi.fn(), refresh: vi.fn() },
  } as unknown as SiteSetupState;
}

afterEach(() => { cleanup(); phone.on = true; });

describe("the website screen's choices on a phone", () => {
  it("keeps the name, the width, 「⋯」 and Publish on the top row, and the pages as tabs", () => {
    const s = site();
    render(<SiteSetupScreen site={s} onOpenLegacy={() => {}} />);
    const head = screen.getByRole("banner");
    expect(within(head).getByRole("heading", { name: "Website" })).toBeTruthy();
    expect([...within(head).getByRole("combobox", { name: "Width" }).querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Desktop", "Tablet", "Mobile"]);
    expect(within(head).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Search", "Website options", "Publish"]);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Home page", "Note page", "Tag page"]);
    // The less used choices are not on the screen itself.
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Advanced")).toBeNull();
    fireEvent.click(within(head).getByRole("button", { name: "Publish" }));
    expect(s.publish.start).toHaveBeenCalled();
  });

  it("has the style, the look, the reader view, the advanced section and the site's address in 「⋯」", () => {
    render(<SiteSetupScreen site={site("https://example.test/s")} onOpenLegacy={() => {}} />);
    expect(screen.getByRole("link", { name: "Open the site" }).getAttribute("href")).toBe("https://example.test/s");
    fireEvent.click(screen.getByRole("button", { name: "Website options" }));
    const sheet = within(screen.getByRole("dialog", { name: "Website options" }));
    expect(sheet.getByRole("combobox", { name: "Home page style" })).toBeTruthy();
    expect(sheet.getByText(/^Look:/)).toBeTruthy();
    expect(sheet.getByRole("switch", { name: "Show only what readers see" })).toBeTruthy();
    expect(sheet.getByText("Advanced")).toBeTruthy();
    expect(sheet.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("says on 「⋯」 that only the reader view is showing, and shows a failed save both on the screen and in the sheet", () => {
    const s = site();
    s.save.status = "error";
    render(<SiteSetupScreen site={s} onOpenLegacy={() => {}} />);
    expect(screen.getByRole("button", { name: "Retry saving" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Website options" }));
    const sheet = within(screen.getByRole("dialog", { name: "Website options" }));
    expect(sheet.getByRole("button", { name: "Retry saving" })).toBeTruthy();
    fireEvent.click(sheet.getByRole("switch", { name: "Show only what readers see" }));
    expect(screen.getByRole("button", { name: "Website options (showing what readers see)", hidden: true }).querySelector(".phone-page-head__dot")).toBeTruthy();
  });

  it("does not rename the contact field called Phone", async () => {
    const { ZH_TW_LATE } = await import("../../../lib/i18n.zh-TW.late");
    expect(ZH_TW_LATE.Phone).toBe("電話");
    expect(ZH_TW_LATE.Mobile).toBe("手機");
  });

  it("leaves the computer's bar as it was", () => {
    phone.on = false;
    render(<SiteSetupScreen site={site()} onOpenLegacy={() => {}} />);
    expect(screen.queryByRole("button", { name: "Website options" })).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("switch", { name: "Show only what readers see" })).toBeTruthy();
    expect(screen.getByText("Advanced")).toBeTruthy();
  });
});

describe("the site's own CSS", () => {
  it("keeps what was typed when the section goes away before the typing pause ends", () => {
    const onCss = vi.fn();
    const shown = render(<AdvancedSection css="" onCss={onCss} onOpenLegacy={() => {}} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a { color: red }" } });
    shown.unmount();
    expect(onCss).toHaveBeenCalledWith("a { color: red }");
  });
});
