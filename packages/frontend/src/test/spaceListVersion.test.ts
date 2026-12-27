// The page's list of spaces follows the permissions (lib/data/spaceList.ts): a list read before a permission changed is
// read again as soon as a sync reports the newer version, also when that change came between the list and the page's first
// sync, or while a list was on its way. Before, such a page thought it could still write until it was reloaded, and kept
// refused words on screen (seen once in fieldsLiveTwoPeople.spec.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: (path: string) => api(path) }));

import { publishSpaces, spacesNow, type Space } from "../lib/spacesState";
import { noteMembershipEpoch, refreshSpaces, resetSpacesForTest } from "../lib/data/spaceList";

/** The server: the permission now, and its version. `versioned`: whether it says the version with the list. */
let server: { permission: "edit" | "view"; epoch: number; versioned: boolean };
const shared = (permission: "edit" | "view"): Space => ({
  id: "cccccccc-3333-4333-8333-333333333333", name: "Team", kind: "shared", is_default: true, owner_actor_id: null,
  capabilities: {}, permission, can_manage: false,
});
const answer = () => ({ spaces: [shared(server.permission)], ...(server.versioned ? { membership_epoch: server.epoch } : {}) });
const lowered = () => { server.permission = "view"; server.epoch++; };
const shown = () => spacesNow().spaces[0]?.permission;
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  resetSpacesForTest();
  server = { permission: "edit", epoch: 7, versioned: true };
  api.mockReset();
  api.mockImplementation(async () => answer());
});

describe("the list of spaces follows the permissions", () => {
  it("lowered between the list and the first sync: the first sync reads the list again", async () => {
    await refreshSpaces();
    lowered();
    noteMembershipEpoch(server.epoch);
    await settled();
    expect(shown()).toBe("view");
  });

  it("nothing changed: the first sync and later ones ask for nothing", async () => {
    await refreshSpaces();
    noteMembershipEpoch(7);
    noteMembershipEpoch(7);
    await settled();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("lowered while a list is on its way (the server says the version: %s): read once more", async (versioned) => {
    server.versioned = versioned;
    await refreshSpaces();
    noteMembershipEpoch(7);
    const old = answer();
    let arrive = (_: unknown) => {};
    api.mockImplementationOnce(() => new Promise((done) => { arrive = done; }));
    const reading = refreshSpaces();
    lowered();
    noteMembershipEpoch(server.epoch);
    arrive(old);
    await reading;
    await settled();
    expect(shown()).toBe("view");
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("a reload that failed is asked for again by the next sync", async () => {
    await refreshSpaces();
    noteMembershipEpoch(7);
    lowered();
    api.mockRejectedValueOnce(new Error("503"));
    noteMembershipEpoch(server.epoch);
    await settled();
    expect(shown()).toBe("edit");
    noteMembershipEpoch(server.epoch);
    await settled();
    expect(shown()).toBe("view");
  });

  it("the copy this device kept is not taken for the server's list", async () => {
    publishSpaces([shared("edit")], { fromServer: false });
    server.permission = "view";
    noteMembershipEpoch(server.epoch);
    await settled();
    expect(shown()).toBe("view");
  });

  it("an older server that does not say the version: the first sync asks for nothing, a later move does", async () => {
    server.versioned = false;
    await refreshSpaces();
    noteMembershipEpoch(7);
    await settled();
    expect(api).toHaveBeenCalledTimes(1);
    lowered();
    noteMembershipEpoch(server.epoch);
    await settled();
    expect(shown()).toBe("view");
  });
});
