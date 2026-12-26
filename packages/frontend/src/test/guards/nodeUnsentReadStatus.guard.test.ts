// On one of the owner's devices (lib/hostCapabilities.ts "localNode"), a value is never "current" while this device keeps changes the
// server does not hold yet, and is again once they are sent (docs/architecture/proposals/local-node-account-mode-2026-12-07.md §9, the
// warning of the front-end state model §154: change where the facts come from before the write queue goes). The facts are the backend's
// count (GET /api/peer/hub `sync.unsent`) and the writes this page's backend took since (lib/data deviceSendState), through the one hook
// every read asks (lib/data/waitingFacts.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("../../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api")>()), api: apiMock }));

import { noWorkspaceData, type NodeTask } from "../../lib/api";
import { resetAppState } from "../../lib/appStore";
import { declareHost } from "../../lib/hostCapabilities";
import { noteDeviceWrite, useDeviceSendState } from "../../lib/data/deviceSendState";
import { useTasksRead, useWorkspaceTasksRead } from "../../lib/data/tasksRead";
import type { HubSync } from "../../lib/data";

const task = (id: string, node_id: string): NodeTask => ({ id, node_id, title: id, status: "todo" });
let hub: HubSync;
const sync = (over: Partial<HubSync>): HubSync => ({ standing: "synced", lastSyncAt: new Date().toISOString(), refusal: null, nextTryAt: null, stuckOn: null, unsent: 0, waitUntil: null, ...over });

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/api/peer/hub") return { state: "joined", hubUrl: "https://onden.example.ts.net", sync: hub };
    throw new Error(`not asked in this test: ${path}`);
  });
  resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" }, tasks: [task("t1", "mine")] } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const reads = () => renderHook(() => ({ note: useTasksRead({ noteId: "mine" }), all: useWorkspaceTasksRead(), device: useDeviceSendState() }));

describe("a device's changes not sent to the server hold every read back", () => {
  it("not current while the backend counts changes not sent; current once they are sent", async () => {
    declareHost("localNode", "https://onden.example.ts.net");
    hub = sync({ unsent: 2 });
    const { result } = reads();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/peer/hub"));
    await waitFor(() => expect(result.current.all.status).toBe("pending"));
    expect(result.current.note.status).toBe("pending");
    expect(result.current.all.unconfirmedSince).not.toBeNull();

    hub = sync({ unsent: 0 });
    act(() => { noteDeviceWrite(); });
    // the write was taken after the last answer was asked: still not sent, whatever that answer said
    expect(result.current.all.status).toBe("pending");
    await waitFor(() => expect(result.current.all.status).toBe("current"), { timeout: 3_000 });
    expect(result.current.note.status).toBe("current");
    expect(result.current.all.unconfirmedSince).toBeNull();
  });

  it("offline when the exchanges find no way to the server, though the browser says it is online", async () => {
    declareHost("localNode", "https://onden.example.ts.net");
    hub = sync({ standing: "retrying", refusal: "peer_unreachable", unsent: 1 });
    const { result } = reads();
    await waitFor(() => expect(result.current.all.status).toBe("offline"));
  });

  it.each(["peer_centre_older", "bundle_derivation_failed", "peer_copy_not_kept"])(
    "keeps unsent tasks pending when the device retries for %s",
    async refusal => {
      declareHost("localNode", "https://onden.example.ts.net");
      hub = sync({ standing: "retrying", refusal, unsent: 1 });
      const { result } = reads();
      // Before the hub answers the status is already pending. Wait for that answer.
      await waitFor(() => expect(result.current.device?.sync?.refusal).toBe(refusal));
      expect(result.current.note.status).toBe("pending");
      expect(result.current.all.status).toBe("pending");
    },
  );

  it("keeps tasks visible when the server no longer accepts this device's changes, until sent", async () => {
    declareHost("localNode", "https://onden.example.ts.net");
    hub = sync({ standing: "stopped", refusal: "peer_revoked", unsent: 1 });
    const { result } = reads();
    await waitFor(() => expect(result.current.device?.sync?.refusal).toBe("peer_revoked"));
    for (const read of [result.current.note, result.current.all]) {
      expect(read.status).toBe("failed");
      expect(read.value).toEqual([task("t1", "mine")]);
      expect(read.unconfirmedSince).not.toBeNull();
    }

    hub = sync({ unsent: 0 });
    act(() => { noteDeviceWrite(); });
    await waitFor(() => expect(result.current.all.status).toBe("current"), { timeout: 3_000 });
    expect(result.current.note.status).toBe("current");
    expect(result.current.all.unconfirmedSince).toBeNull();
  });

  it.each([
    ["stopped", "peer_unknown", 1, "failed"],
    ["stopped", "unauthorized", 1, "failed"],
    ["stopped", "bundle_unknown_sender", 1, "failed"],
    ["stopped", "peer_revoked", 0, "current"],
    ["stopped", "peer_hub_changed", 1, "pending"],
    ["stopped", "bundle_gap", 1, "pending"],
    ["stopped", "bundle_data_shape", 1, "pending"],
    ["waiting", "peer_busy", 1, "pending"],
  ] as const)("reads %s / %s with %i unsent as %s", async (standing, refusal, unsent, status) => {
    declareHost("localNode", "https://onden.example.ts.net");
    hub = sync({ standing, refusal, unsent });
    const { result } = reads();
    await waitFor(() => expect(result.current.device?.sync?.refusal).toBe(refusal));
    expect(result.current.note.status).toBe(status);
    expect(result.current.all.status).toBe(status);
  });

  it("before any answer nothing is known to be sent: not current", async () => {
    declareHost("localNode", "https://onden.example.ts.net");
    apiMock.mockImplementation(() => new Promise(() => {}));
    const { result } = reads();
    expect(result.current.all.status).toBe("pending");
    await act(async () => {});
  });

  it("a page with a server never asks (negative control): its reads go by its queue alone", async () => {
    hub = sync({ unsent: 5 });
    const { result } = reads();
    expect(result.current.all.status).toBe("current");
    await act(async () => {});
    expect(apiMock).not.toHaveBeenCalledWith("/api/peer/hub");
  });
});
