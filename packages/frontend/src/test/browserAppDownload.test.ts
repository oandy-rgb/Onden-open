// A download link of the local edition (lib/browserAppBridge.ts): one notice says the file is being made, then becomes the
// answer in place; nothing is left saying "preparing" after the file is on the device (owner trial 2026-12-11).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/download", () => ({ downloadBlob: vi.fn() }));

import { installFetchBridge } from "../lib/browserAppBridge";
import { getAppState, resetAppState } from "../lib/appStore";
import type { WorkerClient } from "../lib/browserAppWorker";

const realFetch = window.fetch;
let link: HTMLAnchorElement;

function press() {
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetAppState();
  link = document.createElement("a");
  link.href = "/api/backup/full.zip";
  link.setAttribute("download", "");
  document.body.append(link);
});
afterEach(() => { window.fetch = realFetch; link.remove(); resetAppState(); });

describe("downloading through the bridge", () => {
  it("turns its notice into the answer when the file is made", async () => {
    const client = { request: async () => new Response("zip", { headers: { "content-disposition": 'attachment; filename="onden-backup.zip"' } }) } as unknown as WorkerClient;
    installFetchBridge(client);
    press();
    expect(getAppState().toasts).toHaveLength(1);
    expect(getAppState().toasts[0]).toMatchObject({ working: true });
    await settle(); await settle();
    expect(getAppState().toasts).toHaveLength(1);
    expect(getAppState().toasts[0]).toMatchObject({ kind: "success" });
    expect(getAppState().toasts[0]!.working).toBeUndefined();
    expect(getAppState().toasts[0]!.message).toContain("onden-backup.zip");
  });

  it("turns it into an error when the worker refuses", async () => {
    const client = { request: async () => new Response("no", { status: 500 }) } as unknown as WorkerClient;
    installFetchBridge(client);
    press();
    await settle(); await settle();
    expect(getAppState().toasts).toHaveLength(1);
    expect(getAppState().toasts[0]).toMatchObject({ kind: "error" });
  });
});
