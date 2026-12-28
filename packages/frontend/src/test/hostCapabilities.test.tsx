// What the environment can do (lib/hostCapabilities.ts): a page with a server has accounts, members and the membership
// check; the local edition (the browser version, which declares itself before mounting the app) has none of them, so
// neither the account menu nor Settings offers 登出 there. Owner report 2026-11-23: 登出 in the browser version locked
// the workspace for good.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => ({ user: { id: "u1", name: "我", email: "me@this-browser.onden" } }) }));
vi.mock("../lib/capabilities", () => ({ useIsOwner: () => true }));

import { declareHost, declareStorageKept, hostCan, hostKind } from "../lib/hostCapabilities";
import { browserHostKind, pageFor } from "../browserApp/hostKind";
import { getAppState, resetAppState, setMembershipGated } from "../lib/appStore";
import AccountPanel from "../components/AccountPanel";
import AccountSetting, { SignOutSetting } from "../settings/AccountSetting";
import { SETTINGS } from "../settings/registry";
import { peerPairing } from "../lib/data/peerPairing";

afterEach(() => { cleanup(); resetAppState(); });

describe("what this environment can do", () => {
  it("a page with a server has accounts, members and the membership check", () => {
    expect(hostKind()).toBe("server");
    expect([hostCan("accounts"), hostCan("members"), hostCan("membershipCheck"), hostCan("deviceSync"), hostCan("worksOffline")]).toEqual([true, true, true, false, true]);
  });

  // Live editing (modules/collab): the server's web page, and a joined device's page (its backend forwards the room to the server).
  // The trial has no server to reach: a bootstrap that offers it changes nothing there.
  it.each([["server", true], ["localTrial", false], ["localNode", true]] as const)("%s page: live editing offered → %s", (kind, on) => {
    if (kind !== "server") declareHost(kind, kind === "localNode" ? "https://server.example" : null);
    expect(hostCan("liveEditing")).toBe(on);
  });

  it("the local edition has none of them once its shell declared it", () => {
    declareHost("localTrial");
    expect([hostCan("accounts"), hostCan("members"), hostCan("membershipCheck")]).toEqual([false, false, false]);
  });

  it("publishing a website needs a server: the local edition has none, and the website module is off there whatever the workspace says", async () => {
    const { moduleFilterFor, SITE_MODULE, inModuleLibrary, MODULES } = await import("../modules");
    const site = MODULES.find((m) => m.id === SITE_MODULE)!;
    expect(hostCan("publishing")).toBe(true);
    expect([moduleFilterFor([SITE_MODULE!])(SITE_MODULE!), inModuleLibrary(site)]).toEqual([true, true]);
    declareHost("localTrial");
    expect(hostCan("publishing")).toBe(false);
    expect([moduleFilterFor([SITE_MODULE!])(SITE_MODULE!), inModuleLibrary(site)]).toEqual([false, false]);
  });

  it("the local edition makes its own downloads, so it never waits for the browser to start one", () => {
    expect(hostCan("browserDownloads")).toBe(true);
    declareHost("localTrial");
    expect(hostCan("browserDownloads")).toBe(false);
  });

  it("one of the owner's devices (localNode) also has its backend in this page: no website, and the page makes its own downloads", () => {
    declareHost("localNode", "https://onden.example.ts.net");
    expect([hostCan("publishing"), hostCan("browserDownloads")]).toEqual([false, false]);
  });

  it("one of the owner's devices (localNode) has accounts and members, syncs with the server, and has no membership check", () => {
    declareHost("localNode", "https://onden.example.ts.net");
    expect(hostKind()).toBe("localNode");
    expect([hostCan("accounts"), hostCan("members"), hostCan("membershipCheck"), hostCan("deviceSync"), hostCan("worksOffline")]).toEqual([true, true, false, true, true]);
  });

  it("only a device changes its people on the server's page, and it is declared with that server's address", () => {
    expect(hostCan("managePeople")).toBe(true);
    expect(() => declareHost("localNode")).toThrow();
    declareHost("localNode", "https://onden.example.ts.net");
    expect(hostCan("managePeople")).toBe(false);
  });

  // owner 2026-12-13 (PR #2639 comment 7670193482): a commit by this device's backend is the third save confirmation, only on a
  // localNode page whose storage the browser promised to keep
  it("a commit here counts as kept only on a localNode page with the browser's promise (true; not false, not null, not unasked)", () => {
    expect(hostCan("keepsSavesHere")).toBe(false);
    declareStorageKept(true);
    expect(hostCan("keepsSavesHere")).toBe(false); // a server page: the server's acceptance is its confirmation
  });

  it.each([[true, true], [false, false], [null, false], [undefined, false]] as const)("localNode with persist() answering %s → keepsSavesHere %s", (answer, kept) => {
    declareHost("localNode", "https://onden.example.ts.net");
    if (answer !== undefined) declareStorageKept(answer);
    expect(hostCan("keepsSavesHere")).toBe(kept);
  });

  it("a server page tells every acceptance as saved, as before (savedFor), and its website save state is unchanged", async () => {
    const { savedFor } = await import("../lib/data/writeQueue");
    const { saveStatusKey } = await import("../modules/website/studio/designAutosave");
    expect(savedFor({ status: "accepted", where: "server" })).toBe(true);
    expect(savedFor({ status: "accepted" })).toBe(true);
    expect(savedFor({ status: "queued" })).toBe(false);
    expect(saveStatusKey("accepted")).toBe("Website changes saved");
  });

  it("the trial never counts a commit as a confirmation of this kind, even with the promise", () => {
    declareHost("localTrial");
    declareStorageKept(true);
    expect(hostCan("keepsSavesHere")).toBe(false);
  });

  it("the promise is fixed for the page like its kind: a later answer changes nothing", () => {
    declareHost("localNode", "https://onden.example.ts.net");
    declareStorageKept(false);
    declareStorageKept(true);
    expect(hostCan("keepsSavesHere")).toBe(false);
  });

  it("a page does not change kind: the same declaration again is fine, another one throws", () => {
    declareHost("localNode", "https://onden.example.ts.net");
    declareHost("localNode", "https://onden.example.ts.net");
    expect(() => declareHost("localTrial")).toThrow();
    expect(hostKind()).toBe("localNode");
  });

  it("the browser version is a device only once the worker says it joined", async () => {
    const answering = (status: number, body: unknown) => ({ request: async () => new Response(JSON.stringify(body), { status }) });
    expect(await browserHostKind(answering(200, { state: "joined", hubUrl: "https://hub.example", sync: {} }))).toEqual({ kind: "localNode", hubUrl: "https://hub.example" });
    for (const body of [{ state: "none" }, { state: "added", hubUrl: "x" }, { state: "pairing" }, { state: "joined" }, null, "joined"]) expect((await browserHostKind(answering(200, body))).kind).toBe("localTrial");
    // the transport switched off in the worker (no such route), or no answer at all
    expect((await browserHostKind(answering(404, { state: "joined", hubUrl: "https://hub.example" }))).kind).toBe("localTrial");
    expect((await browserHostKind({ request: async () => { throw new Error("gone"); } })).kind).toBe("localTrial");
  });

  it("a joined browser is a device only with the browser's promise to keep its data; refused or unknown, the page is only a way to the server", () => {
    const joined = { kind: "localNode" as const, hubUrl: "https://hub.example" };
    expect(pageFor(joined, true)).toEqual(joined);
    expect(pageFor(joined, false)).toEqual({ kind: "onlineOnly", hubUrl: "https://hub.example", persisted: false });
    expect(pageFor(joined, null)).toEqual({ kind: "onlineOnly", hubUrl: "https://hub.example", persisted: null });
    // the trial is the trial whatever the answer (it says so in its own dialog)
    for (const answer of [true, false, null]) expect(pageFor({ kind: "localTrial", hubUrl: null }, answer)).toEqual({ kind: "localTrial", hubUrl: null });
  });

  it("the membership gate is raised on a server and never in the local edition", () => {
    setMembershipGated(true);
    expect(getAppState().membershipGated).toBe(true);
    setMembershipGated(false);
    declareHost("localTrial");
    setMembershipGated(true);
    expect(getAppState().membershipGated).toBe(false);
  });
});

describe("signing out", () => {
  it("the account menu offers it on a server, and not in the local edition", () => {
    const { unmount } = render(<AccountPanel onBusyChange={() => {}} onOpenMembers={() => {}} />);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    unmount();
    declareHost("localTrial");
    render(<AccountPanel onBusyChange={() => {}} onOpenMembers={() => {}} />);
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    // The person's own spaces are still managed from here (members inside that screen are the next step).
    expect(screen.getByRole("button", { name: "Spaces and members" })).toBeTruthy();
  });

  it("Settings › Account offers it on a server, and not in the local edition", () => {
    const { unmount } = render(<SignOutSetting />);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    unmount();
    declareHost("localTrial");
    render(<SignOutSetting />);
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("searching Settings for 登出 finds the row on a server, and nothing in the local edition", () => {
    const row = SETTINGS.find((s) => s.id === "account.sign_out")!;
    const ctx = {} as Parameters<NonNullable<typeof row.show>>[0];
    expect(row.show?.(ctx) ?? true).toBe(true);
    declareHost("localTrial");
    expect(row.show?.(ctx) ?? true).toBe(false);
  });
});

describe("the stand-in address", () => {
  it("is shown on a server and never in the local edition", () => {
    const panel = render(<AccountPanel onBusyChange={() => {}} onOpenMembers={() => {}} />);
    expect(panel.container.textContent).toContain("me@this-browser.onden");
    panel.unmount();
    declareHost("localTrial");
    const local = render(<AccountPanel onBusyChange={() => {}} onOpenMembers={() => {}} />);
    expect(local.container.textContent).not.toContain("this-browser");
    local.unmount();
    const setting = render(<AccountSetting ctx={{ online: true } as never} />);
    expect(setting.container.textContent).not.toContain("this-browser");
  });
});

describe("signing out on one of the owner's devices", () => {
  it("is offered, as on a server (the account screens are there; what signing out keeps is a later step)", () => {
    declareHost("localNode", "https://onden.example.ts.net");
    render(<SignOutSetting />);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });
});

// A person with no server is not told about one: no address to fill in, nothing about what a server keeps.
describe("settings in the local edition say nothing about a server", () => {
  const ctx = { isOwner: true, online: true } as never;
  const shownIds = () => SETTINGS.filter((d) => d.show?.(ctx) ?? true).map((d) => d.id);

  it("has no server address row; a page with a server keeps it", () => {
    expect(shownIds()).toContain("server.url");
    declareHost("localTrial");
    expect(shownIds()).not.toContain("server.url");
  });

  it("offers no restore of the device's copy, so no sentence of it shows", () => {
    declareHost("localTrial");
    expect(shownIds()).not.toContain("data.backup_restore");
  });

  it("the device copy's download row does not mention a server", () => {
    declareHost("localTrial");
    const def = SETTINGS.find((d) => d.id === "data.backup")!;
    if (def.type !== "custom") throw new Error("expected a widget");
    const Widget = def.component;
    const { container } = render(<Widget ctx={ctx} />);
    expect(container.textContent).not.toBe("");
    expect(container.textContent).not.toMatch(/server/i);
  });
});

// The desktop app is a "server" page (its own backend), and has a server only once it joined one.
describe("the desktop app before it joined a server", () => {
  const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
  const desktop = () => { (window as unknown as { ondenDesktop?: unknown }).ondenDesktop = {}; };
  afterEach(() => { delete (window as unknown as { ondenDesktop?: unknown }).ondenDesktop; vi.unstubAllGlobals(); });

  it.each([
    ["not joined", { state: "none" }, 200, false],
    ["no join route (the switch is off)", {}, 404, false],
    ["joined", { state: "joined", hubUrl: "https://server.example", sync: {} }, 200, true],
    ["asking a server to let it in", { state: "pairing", hubUrl: "https://server.example", rebuilt: false }, 200, false],
    ["joined, pairing again with the server rebuilt from it", { state: "pairing", hubUrl: "https://server.example", rebuilt: true }, 200, true],
    // the notes may already be here from the server while it has not recorded that: the side that says more about copies
    ["admitted, not recorded as joined", { state: "added", hubUrl: "https://server.example" }, 200, true],
  ] as const)("%s → it has a server: %s", async (_, body, status, has) => {
    desktop();
    answer(body, status);
    expect(hostCan("serverCopy")).toBe(true); // not asked yet: nothing is taken away on a guess
    await peerPairing.hubState();
    expect(hostCan("serverCopy")).toBe(has);
  });

  // 「伺服器位址」 is how the desktop app is pointed at another server: it is about changing the address, not about having one.
  it("keeps the address row, joined or not", async () => {
    desktop();
    answer({ state: "none" });
    await peerPairing.hubState();
    const row = SETTINGS.find((d) => d.id === "server.url")!;
    expect(row.show?.({ isOwner: true, online: true } as never) ?? true).toBe(true);
  });

  it("the browser version that joined a server has one", async () => {
    declareHost("localTrial");
    answer({ state: "joined", hubUrl: "https://server.example", sync: {} });
    expect(hostCan("serverCopy")).toBe(false);
    await peerPairing.hubState();
    expect(hostCan("serverCopy")).toBe(true);
  });
});
