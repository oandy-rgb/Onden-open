// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Settings search for the features that are always on (they have no switch and no settings, so a search used to find
// nothing): one row that says where to open it; on the desktop the categories with no match are faded.
vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));
vi.mock("../settings/spacesAndMembers", () => ({ default: () => <div>spaces widget</div> }));
vi.mock("../settings/ModulesSetting", () => ({ default: () => <div>modules widget</div> }));

import SettingsModal from "../settings/SettingsModal";
import { resetAppState } from "../lib/appStore";
import { resetShortcuts } from "../lib/shortcuts";
import { setLocalePref, t } from "../lib/i18n";
import { MODULES, isAlwaysOn } from "../modules";
import { moduleDeclaration } from "../modules/manifests";
import { MOBILE_QUERY } from "../hooks/useIsMobile";

const alwaysOn = MODULES.filter(isAlwaysOn);
const realMatchMedia = window.matchMedia;
const sentenceOf = (id: string) => moduleDeclaration(id)?.whereToOpen ?? "(no sentence)";

function setPhone(phone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: phone && query === MOBILE_QUERY, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function open() {
  render(<SettingsModal online onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} />);
  return userEvent.setup();
}
const searchbox = () => screen.getByRole("searchbox", { name: t("Search settings…") });
const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".settings-sidebar [data-tab]"));
const faded = () => rows().filter((r) => r.classList.contains("settings-nav-item--no-match")).map((r) => r.dataset.tab);
const found = (id: string) => document.querySelector<HTMLElement>(`[data-where-to-open="${id}"]`);

beforeEach(() => { localStorage.clear(); resetShortcuts(); resetAppState(); setPhone(false); act(() => setLocalePref("zh-TW")); });
afterEach(() => { window.matchMedia = realMatchMedia; act(() => setLocalePref("system")); });

describe("settings search finds the features that are always on", () => {
  it("every one of the six says where to open it, in both languages", () => {
    expect(alwaysOn.map((m) => m.id).sort()).toEqual(["calendar", "canvas", "gallery", "kanban", "slides", "table"]);
    for (const mod of alwaysOn) {
      const sentence = moduleDeclaration(mod.id)?.whereToOpen;
      expect(sentence, mod.id).toBeTruthy();
      expect(t(sentence!), mod.id).not.toBe(sentence);
    }
  });

  it.each([["白板", "canvas"], ["簡報", "slides"], ["表格", "table"], ["看板", "kanban"], ["月曆", "calendar"], ["卡片", "gallery"]])(
    "「%s」 lists one row with the sentence, and it is not a control", async (word, id) => {
      const user = open();
      await user.type(searchbox(), word);
      const row = found(id)!;
      expect(row).not.toBeNull();
      expect(row).toHaveTextContent(word);
      expect(row).toHaveTextContent(t(sentenceOf(id)));
      expect(row.querySelector("button, a, input, [role=switch], [tabindex]")).toBeNull();
      expect(row.closest("button, a")).toBeNull();
      expect(screen.queryByText(t("No settings match “{query}”.", { query: word }))).toBeNull();
    });

  it("finds them by their English names", async () => {
    act(() => setLocalePref("en"));
    const user = open();
    await user.type(searchbox(), "canvas");
    expect(found("canvas")).toHaveTextContent("Canvas");
    await user.clear(searchbox());
    await user.type(searchbox(), "slides");
    expect(found("slides")).toHaveTextContent(sentenceOf("slides"));
  });

  it("is not listed while nothing is being searched", async () => {
    const user = open();
    await user.click(rows().find((r) => r.dataset.tab === "modules")!);
    expect(document.querySelector("[data-where-to-open]")).toBeNull();
  });

  it("fades the categories with no match, keeps them usable, and restores them when the search is cleared", async () => {
    const user = open();
    expect(faded()).toEqual([]);
    await user.type(searchbox(), "白板");
    const all = rows().map((r) => r.dataset.tab);
    expect(faded()).toEqual(all.filter((id) => id !== "modules"));
    for (const row of rows()) {
      expect(row).not.toBeDisabled();
      expect(row.getAttribute("aria-disabled")).toBeNull();
      expect(row.tabIndex).toBeGreaterThanOrEqual(0);
    }
    await user.clear(searchbox());
    expect(faded()).toEqual([]);
    await user.type(searchbox(), "白板");
    await user.click(rows().find((r) => r.dataset.tab === "appearance")!);
    expect(faded()).toEqual([]);
    expect(screen.getByRole("radiogroup", { name: t("Theme") })).toBeInTheDocument();
  });

  it("fades by the same matches the results are listed from", async () => {
    act(() => setLocalePref("en"));
    const user = open();
    await user.type(searchbox(), "dark");
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    expect(faded()).not.toContain("appearance");
    expect(faded()).toContain("account");
  });

  it("with no result at all says so and fades every category", async () => {
    const user = open();
    await user.type(searchbox(), "zzqx");
    expect(screen.getByText(t("No settings match “{query}”.", { query: "zzqx" }))).toBeInTheDocument();
    expect(faded()).toEqual(rows().map((r) => r.dataset.tab));
    expect(document.querySelector("[data-where-to-open]")).toBeNull();
  });

  it("lists the sentence on the phone too, as a plain row with no way to press it", async () => {
    setPhone(true);
    const user = open();
    await user.type(searchbox(), "白板");
    const row = found("canvas")!;
    expect(row).toHaveTextContent(t(sentenceOf("canvas")));
    expect(row.querySelector("button, a, svg.lucide-chevron-right")).toBeNull();
    await user.clear(searchbox());
    expect(document.querySelector("[data-where-to-open]")).toBeNull();
  });
});
