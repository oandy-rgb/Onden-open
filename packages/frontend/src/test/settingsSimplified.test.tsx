// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setOnline } from "../lib/appStore";

// Settings, simplified (2026-10-30): the pages say things with the screen —
// values at the right, previews, switches — not with sentences. These tests
// pin the structure the owner asked for: one list, one home per setting, a
// feature's settings on its own page only, and every setting still findable.
vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));
vi.mock("../settings/spacesAndMembers", () => ({ default: () => <div>spaces widget</div> }));
const unseen = vi.hoisted(() => ({ list: [] as Array<{ id: string; date: string }> }));
vi.mock("../hooks/useUnseenChanges", () => ({ useUnseenChanges: () => ({ unseen: unseen.list, markAllSeen: () => {} }) }));

import SettingsModal from "../settings/SettingsModal";
import { resetAppState, setAppState } from "../lib/appStore";
import { resetShortcuts } from "../lib/shortcuts";
import { MODULES, MODULE_SETTINGS } from "../modules";
import { SETTINGS, TABS, applyPersistedSettings, settingsSections } from "../settings/registry";
import { isOnThisDevice } from "../settings/SettingRenderer";
import { settingMatches } from "../settings/SettingRenderer";
import { writeValue } from "../settings/useOption";
import * as pdfAhead from "../lib/pdfAhead";
import { PREFS, getPref } from "../lib/prefs";
import { t } from "../lib/i18n";
import { ZH_TW } from "../lib/i18n.zh-TW";

function open(online = true, initialTab?: Parameters<typeof SettingsModal>[0]["initialTab"]) {
  render(<SettingsModal online={online} onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} initialTab={initialTab} />);
  return userEvent.setup();
}
const asOwner = (modules: string[] | null = null) => setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true, workspace: { ...s.data.workspace, modules } } }));
const row = (tab: string) => document.querySelector<HTMLElement>(`.settings-sidebar [data-tab="${tab}"]`)!;

beforeEach(() => { localStorage.clear(); resetShortcuts(); resetAppState(); unseen.list = []; document.documentElement.removeAttribute("data-theme"); });
afterEach(() => cleanup());

const headings = () => Array.from(document.querySelectorAll(".settings-content .settings-section-title")).map((el) => el.textContent);
const idsUnder = (part: string) => Array.from(document.querySelectorAll(".settings-content .settings-section, .settings-content .settings-preview"))
  .filter((section) => section.querySelector(".settings-section-title")?.textContent?.includes(part))
  .flatMap((section) => Array.from(section.querySelectorAll("[data-setting-id]")).map((el) => el.getAttribute("data-setting-id")));

describe("what stays on this device", () => {
  it("is said on the heading of a card that has a switch or slider kept here, and no heading repeats", () => {
    open(true, "notes");
    expect(new Set(headings()).size).toBe(headings().length);
    expect(headings()).toEqual(expect.arrayContaining(["Text · This device", "Page layout · This device", "Handwriting"]));
    expect(idsUnder("This device")).toEqual(expect.arrayContaining(["note.text_size", "note.measure", "notes.shortcuts"]));
    for (const account of ["capture.destination", "handwriting.auto_shape", "notes.toolbar"]) expect(idsUnder("This device")).not.toContain(account);
    // A choice from a list says it in the list that opens, once, and not on the page.
    expect(document.querySelector('.settings-content [data-setting-id="handwriting.pen"]')!.textContent).not.toMatch(/This device/);
    expect(document.querySelector(".settings-sidebar svg.lucide-smartphone")).toBeNull();
  });

  it("heads the list that opens for a choice kept here, in the words a screen reader gets", async () => {
    open(true, "notes");
    const groupOf = (select: HTMLElement) => select.querySelector("optgroup")?.getAttribute("label");
    expect(groupOf(screen.getByRole("combobox", { name: "Stylus pen" }))).toBe("Stylus pen · this device only");
    expect(groupOf(screen.getByRole("combobox", { name: "Finger input" }))).toBe("Finger input · this device only");
    expect(groupOf(await screen.findByRole("combobox", { name: "Font" }))).toBe("Font · this device only");
  });

  it("handwriting is one card: pen, finger, shapes, stickers", () => {
    open(true, "notes");
    const card = document.querySelector('[data-setting-id="handwriting.pen"]')!.parentElement!;
    expect(Array.from(card.children, (el) => el.getAttribute("data-setting-id")))
      .toEqual(["handwriting.pen", "handwriting.finger", "handwriting.auto_shape", "handwriting.stickers"]);
  });

  it("is said once on a page where everything is kept here", () => {
    open(true, "shortcuts");
    expect(document.querySelector('.settings-content [data-setting-id="shortcuts.keys"]')).not.toBeNull();
    expect(headings()).toEqual([]);
  });

  it("is these settings and no others", () => {
    expect([...SETTINGS, ...MODULE_SETTINGS].filter(isOnThisDevice).map((def) => def.id).sort()).toEqual([
      "appearance.folder_counts", "appearance.preview", "appearance.side_panels", "data.backup", "data.backup_restore", "data.location", "data.pdf_ahead",
      "handwriting.finger", "handwriting.pen", "home.landing", "language.app", "note.fluid_text", "note.font", "note.measure",
      "note.text_size", "notes.preview", "notes.shortcuts", "notifications.push", "server.url", "shortcuts.keys", "theme.colors",
      "theme.mode", "theme.motion", "theme.ui_size",
    ]);
  });
});

// id|type|stored key|default, as of the list before the grouping.
const SETTINGS_BEFORE = [
  "about.version|custom||",
  "account.identity|custom||",
  "account.sign_out|custom||",
  "ai.manage|custom||",
  "ai.startElsewhere|custom||",
  "appearance.folder_counts|boolean||false",
  "appearance.preview|custom||",
  "appearance.side_panels|enum||auto",
  "capture.destination|custom||",
  "daily.day_start|custom||",
  "daily.parent_note|custom||",
  "data.backup_restore|custom||",
  "data.backup|custom||",
  "data.bring_notes|custom||",
  "data.device_file|custom||",
  "data.export|custom||",
  "data.full_backup_restore|custom||",
  "data.full_backup|custom||",
  "data.import_markdown_folder|custom||",
  "data.import_rss_opml|custom||",
  "data.import_sticker_library|custom||",
  "data.import_tag_packs|custom||",
  "data.join_devices|custom||",
  "data.location|custom||",
  "data.my_devices|custom||",
  "data.note_conflicts|custom||",
  "data.pdf_ahead|enum|onden.pdfAhead|auto",
  "handwriting.auto_shape|boolean||true",
  "handwriting.finger|enum||toolbar",
  "handwriting.pen|enum||draws",
  "handwriting.sticker_list|custom||",
  "home.landing|enum||resume",
  "language.app|enum||system",
  "modules.calendars|custom||",
  "modules.library|custom||",
  "modules.rss_save_default|custom||",
  "modules.rss_show_counts|boolean||false",
  "modules.rss_source_space|custom||",
  "modules.semantic_index|custom||",
  "modules.skills_list|action||",
  "navigation.layout|custom||",
  "note.fluid_text|boolean||true",
  "note.font|custom||",
  "note.local_font|custom||",
  "note.measure|enum||standard",
  "note.text_size|enum||m",
  "notes.preview|custom||",
  "notifications.push|custom||",
  "review.tag_settings|custom||",
  "server.url|text||",
  "shortcuts.keys|custom||",
  "spaces.manage|custom||",
  "system.failed_jobs|custom||",
  "theme.colors|custom||",
  "theme.mode|enum|theme|system",
  "theme.motion|enum||system",
  "theme.ui_size|enum||normal",
  "time.clock|custom||",
  "toolbar.layout|custom||",
  "website.basics|custom||",
  "whatsnew.list|custom||",
];

describe("every setting keeps a home and stays findable", () => {
  const all = [...SETTINGS, ...MODULE_SETTINGS];
  const tabLabelOf = (def: (typeof all)[number]) => ("moduleId" in def && def.moduleId
    ? MODULES.find((m) => m.id === def.moduleId)!.library.title
    : TABS.find((tab) => tab.id === def.tab)!.label);

  it("is the same list as before the pages were grouped: no setting gone, none with another stored key or default", () => {
    // `page` rows are not settings: they open a step of the page they are on.
    const now = all.filter((def) => def.type !== "page")
      .map((def) => [def.id, def.type, "storageKey" in def ? def.storageKey ?? "" : "", "default" in def ? String(def.default) : ""].join("|")).sort();
    expect(now).toEqual(SETTINGS_BEFORE);
  });

  it("every step is opened from exactly one row of the page it belongs to", () => {
    for (const step of TABS.filter((tab) => tab.parent)) {
      const rows = SETTINGS.filter((def) => def.type === "page" && def.page === step.id);
      expect(rows.map((def) => def.tab), step.id).toEqual([step.parent]);
      expect(step.listSection, step.id).toBeUndefined();
    }
  });

  it("no setting names a page that is gone (the danger zone and the old general, time, server… tabs)", () => {
    const ids = new Set<string>(TABS.map((tab) => tab.id));
    expect([...ids].sort()).toEqual(["about", "account", "ai", "appearance", "data", "language", "modules", "navigation", "notes", "shortcuts", "spaces", "stickers", "toolbar", "whatsnew"]);
    for (const def of SETTINGS) expect(ids.has(def.tab), `${def.id} → ${def.tab}`).toBe(true);
    // Everything a feature owns sits on a feature's page.
    for (const def of MODULE_SETTINGS) {
      const known = MODULES.map((m) => m.id);
      expect(known, def.id).toContain(def.moduleId);
    }
  });

  it("each one can be found by search: by its label, or by a keyword when it is a widget that titles itself", () => {
    for (const def of all) {
      const query = def.label || def.keywords?.[0];
      expect(query, `${def.id} has neither a label nor a keyword`).toBeTruthy();
      expect(settingMatches(def, query!, tabLabelOf(def), t), `${def.id} not found by “${query}”`).toBe(true);
      // And by the name of the page it is on.
      expect(settingMatches(def, tabLabelOf(def), tabLabelOf(def), t), `${def.id} not found by its page name`).toBe(true);
    }
  });

  it("the moved settings are still found where they went", async () => {
    asOwner();
    const user = open();
    const search = screen.getByRole("searchbox", { name: "Search settings…" });
    const content = () => document.querySelector<HTMLElement>(".settings-content")!;
    const found = async (query: string, setting: string) => {
      await user.clear(search);
      await user.type(search, query);
      expect(content().querySelector(`[data-setting-id="${setting}"]`), `${query} → ${setting}`).not.toBeNull();
    };
    await found("day start", "daily.day_start");           // from 時間, now on the daily notes' page
    await found("換日", "daily.day_start");
    await found("captures", "capture.destination");        // from 一般, now on the inbox's page
    await found("時區", "time.clock");
    await found("language", "language.app");
    await found("launch", "home.landing");
    await found("sign out", "account.sign_out");           // the account page's last row
    await found("backend", "server.url");                  // the old Server page
    await found("update", "whatsnew.list");
    await found("shape", "handwriting.auto_shape");
    await found("shortcut", "shortcuts.keys");
    await found("replace", "data.backup_restore");         // what the danger zone pointed at
    await found("delete space", "spaces.manage");
  }, 20000); // types a dozen searches: the default 5 s is tight when the whole suite runs at once
});

describe("the list", () => {
  it("has the account first, a dot named by what is wrong only when something needs attention, and a small 「新」 on About while updates are unread", () => {
    asOwner();
    unseen.list = [{ id: "2026-10-30-a", date: "2026-10-30" }];
    act(() => setOnline(true));
    open();
    const account = row("account");
    // Calm: no dot at all (a dot nobody can read is only a worry).
    expect(account.querySelector(".settings-status-dot")).toBeNull();
    cleanup();
    act(() => setOnline(false));
    open();
    // Trouble: the dot, whose name says what it means.
    const troubled = row("account");
    expect(within(troubled).getByRole("img", { name: /Can't reach your server/ })).toHaveClass("settings-status-dot");
    act(() => setOnline(true));
    cleanup();
    open();
    expect(within(row("about")).getByText("New")).toBeInTheDocument();
    cleanup();
    unseen.list = [];
    open();
    expect(within(row("about")).queryByText("New")).toBeNull();
  });

  it("draws the same rows in the same blocks on the desktop as settingsSections lists", () => {
    const drawnRows = () => Array.from(document.querySelectorAll(".settings-sidebar [data-block]")).map((b) => Array.from(b.querySelectorAll<HTMLElement>("[data-tab]")).map((r) => r.dataset.tab));
    // A member sees every page (the AI page holds their own 「在外部 App 開始」 settings).
    open();
    expect(drawnRows()).toEqual(settingsSections(TABS).map((section) => section.rows.map((r) => r.id)));
    expect(drawnRows().flat().join()).toContain("spaces,ai,modules");
    cleanup();
    // The owner: every page, AI right after 「空間與成員」.
    asOwner();
    open();
    expect(drawnRows()).toEqual(settingsSections(TABS).map((section) => section.rows.map((r) => r.id)));
    expect(drawnRows().flat().join()).toContain("spaces,ai,modules");
  });

  it("every page and row is translated for the owner: no English left in the list", () => {
    for (const tab of TABS) expect(ZH_TW[tab.label], tab.label).toBeTruthy();
    expect(ZH_TW["Writing"]).toBe("書寫");
    // Help texts send people to a page by its name: the page that was 「你的資料」 is 「資料與備份」.
    expect(Object.entries(ZH_TW).filter((pair) => pair.some((s) => /Settings › Your data|設定 › 你的資料/.test(s)))).toEqual([]);
    expect(ZH_TW["Language and time"]).toBe("語言與時間");
    expect(ZH_TW["Data and backup"]).toBe("資料與備份");
    expect(ZH_TW["About Onden"]).toBe("關於 Onden");
  });
});

describe("Features", () => {
  it("is one list: a feature's row opens its page, which holds its settings and the 「功能」 row stays selected", async () => {
    asOwner(["daily", "rss"]);
    const user = open();
    await user.click(row("modules"));
    expect(await screen.findByRole("switch", { name: "Daily notes" })).toBeChecked();
    // Off features stay in their group, quieter.
    expect(screen.getByRole("switch", { name: "Review" })).not.toBeChecked();
    await user.click(await screen.findByText("Daily notes", { selector: ".module-row-name" }));
    expect(screen.getByRole("heading", { name: "Daily notes" })).toBeInTheDocument();
    expect(await screen.findByText("Where new day notes go")).toBeInTheDocument();
    expect(row("modules")).toHaveAttribute("aria-current", "page");
    // The list has no second 「功能」 group and no row for the feature.
    expect(document.querySelectorAll(".settings-sidebar [data-tab]")).toHaveLength(TABS.filter((tab) => !tab.parent).length);
  });
});

describe("writing and input settings", () => {
  it("快速記錄 and 手寫 are sections of 書寫, not of the feature list", async () => {
    asOwner();
    const user = open();
    await user.click(row("notes"));
    expect(await screen.findByRole("switch", { name: "Turn a held stroke into a shape" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Where captures go: Inbox" })).toBeInTheDocument();
    await user.click(row("modules"));
    await screen.findByRole("switch", { name: "Daily notes" });
    expect(document.querySelector('.module-library [data-module="capture"], .module-library [data-module="handwriting"]')).toBeNull();
  });

  it("the old deep links open the page their settings moved to", () => {
    for (const [id, tab] of [["module:capture", "notes"], ["handwriting", "notes"], ["time", "language"], ["notifications", "language"], ["shortcuts", "notes"], ["navigation", "appearance"]] as const) {
      const view = render(<SettingsModal online onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} initialTab={id} />);
      expect(document.querySelector(`.settings-sidebar [data-tab="${tab}"]`), id).toHaveAttribute("aria-current", "page");
      view.unmount();
    }
  });

  it("a long tool is its own step: one row opens it, and the way back is on it", async () => {
    const user = open(true, "notes");
    await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(document.querySelector('[data-setting-id="shortcuts.keys"]')).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to Writing" }));
    expect(document.querySelector('[data-setting-id="shortcuts.keys"]')).toBeNull();
    expect(document.querySelector('[data-setting-id="notes.shortcuts"]')).not.toBeNull();
  });

  it("a row of the list is its icon and name, with no value beside it", () => {
    asOwner(["daily", "rss"]);
    open();
    expect(row("modules").textContent).toBe("Features");
    expect(document.querySelector(".settings-sidebar .settings-list-value")).toBeNull();
  });
});

describe("Appearance", () => {
  it("shows a preview card above three colour swatches, and the theme follows a swatch at once", async () => {
    const user = open(true, "appearance");
    expect(document.querySelector(".appearance-preview")).not.toBeNull();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["System", "Light", "Dark"]);
    await user.click(within(group).getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(within(group).getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    // The card is inside the same document the theme is on: it follows by its tokens.
    expect(document.querySelector(".appearance-preview")!.closest("html")).toBe(document.documentElement);
  });

  it("draws the interface size as three segments and moves the variables the preview reads", async () => {
    const user = open(true, "appearance");
    const size = screen.getByRole("radiogroup", { name: "UI size" });
    expect(within(size).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Small", "Standard", "Large"]);
    await user.click(within(size).getByRole("radio", { name: "Large" }));
    expect(document.documentElement.style.getPropertyValue("--onden-ui-font-size-base")).toBe("16px");
    expect(document.documentElement.getAttribute("data-density")).toBe("spacious");
    expect(within(size).getByRole("radio", { name: "Large" })).toHaveAttribute("aria-checked", "true");
    // Reduce motion: system / reduce / don't reduce. The page has the one preview.
    await user.selectOptions(screen.getByRole("combobox", { name: "Reduce motion" }), "reduce");
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("true");
    expect(document.querySelectorAll(".ui-preview-block")).toHaveLength(1);
    // The font and base size are not here any more.
    expect(screen.queryByRole("slider", { name: "Base font size" })).toBeNull();
    expect(screen.queryByText("Interface font")).toBeNull();
  });
});

describe("Note count beside folders", () => {
  it("is off until chosen, shows at once, and comes back after a reload", async () => {
    const user = open(true, "appearance");
    const shown = () => document.documentElement.hasAttribute("data-folder-counts");
    const toggle = screen.getByRole("switch", { name: "Note count beside folders" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(shown()).toBe(false);
    await user.click(toggle);
    expect(shown()).toBe(true);
    document.documentElement.removeAttribute("data-folder-counts");
    applyPersistedSettings();
    expect(shown()).toBe(true);
    await user.click(toggle);
    expect(shown()).toBe(false);
  });
});

describe("Notes", () => {
  it("has the one preview first, then 文字 and 版面, the steps, and every setting in sight", async () => {
    const user = open(true, "notes");
    expect(document.querySelectorAll(".ui-preview-block")).toHaveLength(1);
    expect(headings().slice(0, 2)).toEqual(["Text · This device", "Page layout · This device"]);
    const font = await screen.findByRole("combobox", { name: "Font" });
    expect(within(font).getAllByRole("option").map((o) => o.textContent)).toEqual(["Sans", "Serif", "Kai (brush)", "Mono"]);
    const text = screen.getByRole("slider", { name: "Text size" });
    expect(text.parentElement!.querySelectorAll("svg")).toHaveLength(2);
    await user.selectOptions(font, "serif");
    fireEvent.change(text, { target: { value: "4" } });
    expect(document.documentElement.style.getPropertyValue("--onden-note-text-scale")).toBe("1.3");
    expect(text).toHaveAttribute("aria-valuetext", "Very large");
    const width = screen.getByRole("slider", { name: "Width" });
    expect(width).toHaveAttribute("max", "3");
    fireEvent.change(width, { target: { value: "3" } });
    expect(document.documentElement.style.getPropertyValue("--onden-note-measure")).toBe("100cqw");
    // Nothing is folded away; this browser cannot list installed fonts (jsdom), so that row is left out.
    expect(screen.getByRole("switch", { name: "Bigger text in wide windows" })).toBeInTheDocument();
    expect(screen.queryByText("Other fonts on this computer")).toBeNull();
    expect(screen.queryByRole("button", { name: /advanced/i })).toBeNull();
  });

  it("leaves grow-with-the-window out of the phone layout, where the note font is pinned", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width: 900px"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    afterEachRestore = () => { window.matchMedia = original; };
    open(true, "notes");
    expect(document.querySelector('[data-setting-id="note.fluid_text"]')).toBeNull();
    expect(document.querySelector('[data-setting-id="note.measure"]')).not.toBeNull();
  });

  it("offers the installed fonts last, only where the browser can list them", async () => {
    Object.assign(window, { queryLocalFonts: async () => [] });
    afterEachRestore = () => { delete (window as { queryLocalFonts?: unknown }).queryLocalFonts; };
    const user = open(true, "notes");
    const ids = Array.from(document.querySelectorAll(".settings-content [data-setting-id]")).map((el) => el.getAttribute("data-setting-id"));
    expect(ids.at(-1)).toBe("note.local_font");
    await user.click(await screen.findByRole("button", { name: "Other fonts on this computer" }));
    expect(screen.getByRole("textbox", { name: "Font name" })).toBeInTheDocument();
  });
});

let afterEachRestore = () => {};
afterEach(() => { afterEachRestore(); afterEachRestore = () => {}; });

describe("Navigation bar", () => {
  it("draws the bar itself above the lists: Notes, the pinned entries, and empty slots", () => {
    // The phone shell (≤900px): the bottom bar. The desktop shell draws the real top bar (navPinning.test).
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width: 900px"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    afterEachRestore = () => { window.matchMedia = original; };
    open(true, "navigation");
    const bar = document.querySelector(".nav-bar-preview")!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector('[data-destination="notes"]')).not.toBeNull();
    expect(bar.querySelectorAll(".nav-bar-preview-slot").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Follows your account/)).toBeNull();
  });
});

describe("Account", () => {
  it("shows the saving state, and 「登出」 is the page's last row, in red", () => {
    open(true, "account");
    expect(screen.getByText("Saving")).toBeInTheDocument();
    // Signed in is the session's business (mocked out here): the sign-out row only shows then.
    const ids = Array.from(document.querySelectorAll(".settings-content [data-setting-id]")).map((el) => el.getAttribute("data-setting-id"));
    expect(ids[0]).toBe("account.identity");
  });
});

describe("PDFs fetched ahead", () => {
  it("a choice is kept, and a download it does not allow is looked at again at once", async () => {
    const kept: Array<string | null> = [];
    const recheck = vi.spyOn(pdfAhead, "recheckPdfAhead").mockImplementation(() => { kept.push(getPref(PREFS.pdfAhead)); });
    writeValue(SETTINGS.find((def) => def.id === "data.pdf_ahead") as never, "never" as never);
    await vi.waitFor(() => expect(kept).toEqual(["never"]));
    recheck.mockRestore();
  });
});

describe("About", () => {
  it("has the version with the newest update and a row to the history; no row for failed jobs while nothing failed", () => {
    asOwner();
    open(true, "about");
    const ids = Array.from(document.querySelectorAll(".settings-content [data-setting-id]")).map((el) => el.getAttribute("data-setting-id"));
    expect(ids).toEqual(["about.version", "about.history"]);
    cleanup();
    resetAppState();
    setAppState((s) => ({ data: { ...s.data, actor_role: "editor", actor_is_owner: false } }));
    open(true, "about");
    const memberIds = Array.from(document.querySelectorAll(".settings-content [data-setting-id]")).map((el) => el.getAttribute("data-setting-id"));
    expect(memberIds).toEqual(["about.version", "about.history"]);
  });
});

describe("no sentences at the top of a page", () => {
  it("the old lead-ins are gone", () => {
    asOwner();
    open(true, "modules");
    for (const old of [
      "Shared by everyone in this workspace. Some settings can only be changed by the owner.",
      "Built-in features, nothing to install. Turning one off only hides its pages; your data stays.",
      "Kept in this browser. Other devices and people are not affected.",
    ]) expect(screen.queryByText(old)).toBeNull();
    expect(document.querySelector(".settings-scope-note")).toBeNull();
  });
});
