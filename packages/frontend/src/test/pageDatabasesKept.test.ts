// @vitest-environment jsdom
// 「重新開始」 deletes the page's own databases. The worker's hold the notes (the other copy too), and a file brought from another
// device waits in one until the page has loaded again: neither may go with them.
import { afterEach, expect, it, vi } from "vitest";
import { BROWSER_APP_DB_PREFIX } from "@onden/markdown/contract";
import { deletePageDatabases } from "../lib/browserAppBridge";
import { BROUGHT_FILE_DB } from "../lib/broughtFile";

afterEach(() => vi.unstubAllGlobals());

it("the page's databases go; the worker's and the brought file's stay", async () => {
  const deleteDatabase = vi.fn();
  const names = ["the-page-mirror", `${BROWSER_APP_DB_PREFIX}notes`, BROUGHT_FILE_DB];
  vi.stubGlobal("indexedDB", { databases: async () => names.map((name) => ({ name, version: 1 })), deleteDatabase });
  await deletePageDatabases();
  expect(deleteDatabase.mock.calls).toEqual([["the-page-mirror"]]);
});
