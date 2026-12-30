// A phone has no top bar: each page's own head (components/phone/PhonePageHead) names it once, with the same
// name the bottom bar and 更多 use (hooks/shellNavigation), and holds its buttons beside search. A computer keeps
// the top bar and the title rows.

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { lazy } from "react";
import { BookOpen, Bell } from "lucide-react";
import { PhonePageHead } from "../components/phone";
import { onSearchRequest } from "../lib/searchRequest";
import ReadingScreen from "../components/ReadingScreen";
import TimelineLens from "../components/TimelineLens";
import ModuleNotImported from "../components/ModuleNotImported";
import TasksMode from "../modules/tasks/TasksMode";
import LocalGraphLens from "../modules/graph/LocalGraphLens";
import ReviewStatusPage from "../modules/review/ReviewStatusPage";
import { reminderAction } from "../modules/tasks/ReminderToggle";
import { viewLabel, getNavDestinations } from "../hooks/shellNavigation";
import { importedFeatures } from "../hooks/useImportedFeatures";
import { moduleFilterFor, type ModuleScreenProps } from "../modules";
import { noWorkspaceData } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

const { openQuickAddTask } = vi.hoisted(() => ({ openQuickAddTask: vi.fn() }));
vi.mock("../modules/tasks/openQuickAddTask", () => ({ openQuickAddTask }));
vi.mock("../lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "u1", name: "Andy", email: "a@example.com" } } }), signOut: vi.fn() },
}));
vi.mock("../lib/accountStorage", async (original) => ({ ...await original<typeof import("../lib/accountStorage")>(), boundAccountId: () => "u1" }));
vi.mock("../lib/localDb", () => ({ getPendingWrites: vi.fn(async () => []) }));
vi.mock("../modules/graph/AllCardsGraph", () => ({ default: () => <p>graph</p> }));
vi.mock("../components/history", () => ({ WorkspaceHistory: () => <p>changes</p> }));

const tasksPage = (permission: "default" | "denied" | "granted" | "unsupported" = "unsupported", onEnable = vi.fn()) => (
  <TasksMode online onSelectNode={vi.fn()} onRefresh={vi.fn()} onError={vi.fn()} reminderPermission={permission} onEnableReminders={onEnable} />
);
const screenProps = { online: true, target: null, onOpenNode: vi.fn(), onRefresh: vi.fn(), onImmersiveChange: vi.fn() };

beforeEach(() => { resetAppState({ data: { ...noWorkspaceData }, online: true }); openQuickAddTask.mockReset(); });
afterEach(() => { cleanup(); clearPhoneLayout(); });

const head = (container: HTMLElement) => container.querySelector<HTMLElement>(".phone-page-head")!;

describe("the phone page head", () => {
  it("uses the name the navigation already has for each destination", () => {
    setPhoneLayout(true);
    const nav = getNavDestinations({ mode: "notes" }, { setMode() {}, onOpenModule() {}, onOpenFeature() {} },
      importedFeatures(moduleFilterFor(["daily", "tasks", "rss", "review", "website"]), []));
    const entries = [...nav.core, ...nav.modules];
    expect(entries.length).toBeGreaterThan(4);
    for (const entry of entries) {
      // The reading hub's entry id is not a view id; its sections are (viewLabel maps them to 「Reading」).
      const view = entry.view ?? entry.id;
      expect(viewLabel(view)).toBe(entry.label);
    }
  });

  it("is not drawn on a computer", () => {
    const { container } = render(<PhonePageHead title="Map" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the page, holds search, and a lone action beside it", () => {
    setPhoneLayout(true);
    const searched = vi.fn();
    const stop = onSearchRequest(searched);
    const onSelect = vi.fn();
    render(<PhonePageHead title="Map" actions={[{ id: "bell", label: "Ring", Icon: Bell, onSelect }]} />);
    expect(screen.getByRole("heading", { name: "Map" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(searched).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Ring" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    stop();
  });

  it("never shows more than two icons: everything else goes behind ⋯", () => {
    setPhoneLayout(true);
    const ring = vi.fn(), pick = vi.fn();
    const { container } = render(<PhonePageHead title="Map"
      actions={[{ id: "bell", label: "Ring", Icon: Bell, onSelect: ring }]}
      menu={[{ id: "sort", label: "By name", checked: true, onSelect: pick }]} />);
    expect(head(container).querySelectorAll("button")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Ring" }));
    expect(ring).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "By name" }));
    expect(pick).toHaveBeenCalledTimes(1);
  });
});

describe("the head's tab row", () => {
  // jsdom lays nothing out: a row 300px wide at the left edge, tabs 100px each, moved by the row's scrollLeft.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "tablist") return { left: 0, right: 300 } as DOMRect;
      const left = [...this.parentElement!.children].indexOf(this) * 100 - this.parentElement!.scrollLeft;
      return { left, right: left + 100 } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const row = (current: number) => <PhonePageHead label="Feeds"
    tabs={Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, label: `t${i}`, current: i === current, onSelect: () => {} }))} />;

  it("shows the chosen tab when the row appears, and when the choice changes", () => {
    setPhoneLayout(true);
    const { rerender } = render(row(7));
    expect(screen.getByRole("tablist").scrollLeft).toBe(500);
    rerender(row(1));
    expect(screen.getByRole("tablist").scrollLeft).toBe(100);
  });
});

describe("a page whose function is off", () => {
  it("phone: still has its head, so search is not lost", () => {
    setPhoneLayout(true);
    render(<ModuleNotImported moduleId="website" />);
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
  });
});

describe("Tasks page", () => {
  it("phone: no title row; one ＋, on the 待辦 line and not in the head, opens the quick add", async () => {
    setPhoneLayout(true);
    setAppState({ data: { ...noWorkspaceData } });
    const { container } = render(tasksPage());
    expect(container.querySelector(".tasks-mode-header")).toBeNull();
    const add = await waitFor(() => screen.getByRole("button", { name: "Add task" }));
    expect(head(container)).not.toContainElement(add);
    fireEvent.click(add);
    expect(openQuickAddTask).toHaveBeenCalledTimes(1);
  });

  it("phone: blocked notifications are a quiet bell that says why when tapped; allowed ones show nothing", async () => {
    setPhoneLayout(true);
    const { rerender } = render(tasksPage("denied"));
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "More actions" })));
    const bell = await waitFor(() => screen.getByRole("menuitem", { name: "Reminders blocked" }));
    expect(bell).toBeVisible();
    rerender(tasksPage("granted"));
    expect(screen.queryByRole("button", { name: /Reminders|Remind me/ })).toBeNull();
  });

  it("phone: while notifications can still be asked, the bell asks", async () => {
    setPhoneLayout(true);
    const enable = vi.fn();
    render(tasksPage("default", enable));
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "More actions" })));
    fireEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: "Remind me when due" })));
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it("the bell exists only while reminders are off", () => {
    const t = (key: string) => key;
    expect(reminderAction("granted", vi.fn(), t)).toBeNull();
    expect(reminderAction("unsupported", vi.fn(), t)).toBeNull();
    expect(reminderAction("denied", vi.fn(), t)?.id).toBe("reminders");
  });

  it("desktop: the calendar's own top bar has the reminder state, and 新增任務 tops its left column (no title row)", async () => {
    const { container } = render(tasksPage("denied"));
    const bar = await waitFor(() => { const el = container.querySelector<HTMLElement>(".cal-head"); expect(el).not.toBeNull(); return el!; });
    expect(container.querySelector(".tasks-mode-header")).toBeNull();
    expect(within(bar).getByText("Reminders blocked")).toBeTruthy();
    fireEvent.click(within(container.querySelector<HTMLElement>(".cal-side")!).getByRole("button", { name: "Add task" }));
    expect(openQuickAddTask).toHaveBeenCalledTimes(1);
  });
});

describe("Reading and History", () => {
  const section = (id: string) => ({ id, label: id, Icon: BookOpen, order: 0, Component: lazy(async () => ({ default: (_: ModuleScreenProps) => <p>body</p> })) });

  it("phone: the head says 「Reading」 once, or holds the sections as tabs", () => {
    setPhoneLayout(true);
    const one = render(<ReadingScreen activeId="a" onSelect={vi.fn()} {...screenProps} sections={[section("a")]} />);
    expect(screen.getAllByRole("heading", { name: "Reading" })).toHaveLength(1);
    expect(one.container.querySelector(".reading-hub-head")).toBeNull();
    one.unmount();
    const onSelect = vi.fn();
    render(<ReadingScreen activeId="a" onSelect={onSelect} {...screenProps} sections={[section("a"), section("b")]} />);
    expect(screen.queryByRole("heading", { name: "Reading" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "b" }));
    expect(onSelect).toHaveBeenCalledWith("b");
  });

  it("desktop: the 「Reading」 title stays", () => {
    render(<ReadingScreen activeId="a" onSelect={vi.fn()} {...screenProps} sections={[section("a")]} />);
    expect(screen.getByRole("heading", { name: "Reading" })).toBeTruthy();
  });

  it("History: no title row on a phone, kept on a computer", () => {
    setPhoneLayout(true);
    const phone = render(<TimelineLens />);
    expect(screen.queryByRole("heading", { name: "History" })).toBeNull();
    phone.unmount();
    clearPhoneLayout();
    render(<TimelineLens />);
    expect(screen.getByRole("heading", { name: "History" })).toBeTruthy();
  });
});

// Each of these pages has a title row of its own on a computer; a phone's head stands in for it, so the page leaves it out.
describe("pages with their own title row", () => {
  const pages = [
    ["Graph", (phone: boolean) => <LocalGraphLens phone={phone} selectedNodeId={null} nodes={[]} edges={[]} tags={[]} onSelectNode={vi.fn()} />, ".node-lens-header"],
    ["Review status", () => <ReviewStatusPage online={false} onBack={vi.fn()} onOpenNode={vi.fn()} />, ".panel-header"],
  ] as const;

  it.each(pages)("%s: a phone draws only the head, a computer only the row", (_name, page, row) => {
    setPhoneLayout(true);
    const phone = render(page(true));
    expect(head(phone.container)).toBeTruthy();
    expect(phone.container.querySelector(row)).toBeNull();
    phone.unmount();
    clearPhoneLayout();
    const computer = render(page(false));
    expect(computer.container.querySelector(row)).not.toBeNull();
  });
});
