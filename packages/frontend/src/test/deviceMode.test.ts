// @vitest-environment jsdom
// The browser version served beside the server page (lib/deviceMode.ts): what leaving it for the server page takes with it, what it must not
// delete in the origin's shared storage, and which Service Worker is its own.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetVerifiedAccount, rememberVerifiedAccount, verifiedAccountFor } from "../lib/accountStorage";
import { deletePageDatabases } from "../lib/browserAppBridge";
import { programController } from "../lib/browserAppMedia";
import { besideServerPage, enterOwnCopy, goToServerPage, isSettingUpOwnCopy } from "../lib/deviceMode";

const source = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");
const constant = (path: string, name: string) => new RegExp(`const ${name} = "([^"]+)";`).exec(source(path))?.[1];
const OWN_COPY_PATH = "/own/";

const seen = vi.hoisted(() => [] as string[]);
vi.mock("../lib/data", () => ({ localCopy: { endBeforeErase: () => {} } }));
vi.mock("../lib/pageUrl", async (load) => ({ ...(await load<typeof import("../lib/pageUrl")>()), leaveFor: (address: string) => { seen.push(`leave ${address}`); } }));
vi.mock("../lib/keptProgram", () => ({ releaseProgram: async () => { seen.push("release"); } }));

const at = (path: string) => Object.defineProperty(document, "baseURI", { configurable: true, get: () => `https://onden.test${path}` });
const worker = (registration: { scope: string; unregister: () => Promise<boolean> } | undefined, controller: { scriptURL: string } | null = null) =>
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller, getRegistration: async () => registration } });

beforeEach(() => {
  seen.length = 0;
  vi.stubGlobal("caches", { delete: async (name: string) => { seen.push(`delete ${name}`); return true; } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "baseURI");
  Reflect.deleteProperty(navigator, "serviceWorker");
});

it("leaving the own copy takes the choice, its kept program and its worker, then goes", async () => {
  at(OWN_COPY_PATH);
  worker({ scope: "https://onden.test/own/", unregister: async () => { seen.push("unregister"); return true; } });
  await goToServerPage("https://onden.test");
  expect(seen).toEqual(["delete onden-own-copy", "release", "unregister", "leave https://onden.test"]);
});

it("the server page's worker is never unregistered in its place", async () => {
  at(OWN_COPY_PATH);
  worker({ scope: "https://onden.test/", unregister: async () => { seen.push("unregister"); return true; } });
  await goToServerPage("https://onden.test");
  expect(seen).not.toContain("unregister");
});

it("a browser version at an address of its own only goes", async () => {
  at("/onden/");
  expect(besideServerPage()).toBe(false);
  await goToServerPage("https://server.test");
  expect(seen).toEqual(["leave https://server.test"]);
});

it("beside the server page, a browser that did not choose its own copy is sent to the server page", async () => {
  at(OWN_COPY_PATH);
  vi.stubGlobal("caches", { has: async () => false });
  expect(await enterOwnCopy()).toBe(false);
  expect(seen).toEqual(["leave https://onden.test/"]);
});

it("…and one that chose it, or a browser version at an address of its own, goes in", async () => {
  vi.stubGlobal("caches", { has: async (name: string) => name === "onden-own-copy" });
  at(OWN_COPY_PATH);
  expect(await enterOwnCopy()).toBe(true);
  at("/onden/");
  vi.stubGlobal("caches", { has: async () => false });
  expect(await enterOwnCopy()).toBe(true);
  expect(seen).toEqual([]);
});

it("beside the server page, the not yet joined copy neither reads nor changes the server page's account record", async () => {
  localStorage.setItem("onden_verified_account", JSON.stringify({ server: window.location.origin, userId: "owner" }));
  const record = localStorage.getItem("onden_verified_account");
  at(OWN_COPY_PATH);
  vi.stubGlobal("caches", { has: async () => true });
  expect(await enterOwnCopy()).toBe(true);
  expect(verifiedAccountFor("")).toBeNull();
  rememberVerifiedAccount("trial", "");
  await forgetVerifiedAccount();
  expect(localStorage.getItem("onden_verified_account")).toBe(record);
  expect(seen).toEqual([]);
  localStorage.clear();
});

it("beside the server page, erasing this copy leaves the server page's databases and what it has not sent", async () => {
  at(OWN_COPY_PATH);
  const deleteDatabase = vi.fn();
  vi.stubGlobal("indexedDB", { databases: async () => ["onden-storage", "onden-journal", "onden-typing"].map((name) => ({ name, version: 1 })), deleteDatabase });
  await deletePageDatabases();
  expect(deleteDatabase).not.toHaveBeenCalled();
});

it("the server page's worker is not taken for the browser version's", () => {
  worker(undefined, { scriptURL: "https://onden.test/sw.js" });
  expect(programController()).toBeNull();
  worker(undefined, { scriptURL: "https://onden.test/own/media-sw.js" });
  expect(programController()).not.toBeNull();
});

it("the server page's worker reads the same choice at the same path", () => {
  expect(constant("src/lib/deviceMode.ts", "OWN_COPY_CHOICE")).toBeDefined();
  expect(constant("src/lib/ownCopyHandoff.ts", "OWN_COPY_PATH")).toBeDefined();
  expect(constant("public/sw.js", "OWN_COPY")).toBe(constant("src/lib/deviceMode.ts", "OWN_COPY_CHOICE"));
  expect(constant("public/sw.js", "OWN_COPY_PATH")).toBe(constant("src/lib/ownCopyHandoff.ts", "OWN_COPY_PATH"));
  expect(constant("public/sw.js", "KEEP_PARAM")).toBe(constant("src/lib/deviceMode.ts", "KEEP_PARAM"));
});

it("beside the server page, ?keep=1 goes in without the choice, to set the copy up", async () => {
  at("/own/?keep=1");
  vi.stubGlobal("caches", { has: async () => false });
  window.history.replaceState(null, "", "/?keep=1");
  expect(await enterOwnCopy()).toBe(true);
  expect(isSettingUpOwnCopy()).toBe(true);
  window.history.replaceState(null, "", "/");
  expect(seen).toEqual([]);
});

it("…and once chosen, the same address is the own copy as usual", async () => {
  at("/own/?keep=1");
  vi.stubGlobal("caches", { has: async () => true });
  window.history.replaceState(null, "", "/?keep=1");
  expect(await enterOwnCopy()).toBe(true);
  expect(isSettingUpOwnCopy()).toBe(false);
  window.history.replaceState(null, "", "/");
});
