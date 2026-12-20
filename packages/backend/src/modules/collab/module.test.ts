// The experiment is off unless asked for: with it off the module adds no route, no listener and no bootstrap flag, so
// the server answers exactly as it did before the module existed.

import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mountModules, MODULES } from "../index.js";
import { collabModule } from "./index.js";
import { collabEnabled } from "../../services/collabFlag.js";
import { collabRooms } from "./rooms.js";

// Who listens for saves made elsewhere: counted at the one place a listener is added.
const listening = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../services/bodyCommitted.js", async (original) => {
  const real = await original<typeof import("../../services/bodyCommitted.js")>();
  return {
    ...real,
    onBodyCommitted: (listener: Parameters<typeof real.onBodyCommitted>[0]) => {
      listening.count++;
      const stop = real.onBodyCommitted(listener);
      return () => { listening.count--; stop(); };
    },
  };
});
import { mountedRoutes } from "../../test/helpers/appRoutes.js";

const FLAG = "ONDEN_REALTIME_COLLAB";
const saved = process.env[FLAG];
afterEach(() => {
  if (saved === undefined) delete process.env[FLAG]; else process.env[FLAG] = saved;
  collabRooms.stopListening();
});

const mount = () => {
  const app = new Hono<{ Variables: { actor: null } }>();
  mountModules(app as never, [collabModule], { moduleImported: async () => true });
  return app;
};

describe("live editing is an experiment, off by default", () => {
  it("off: no route, no listener, flag reads false", () => {
    delete process.env[FLAG];
    expect(collabEnabled()).toBe(false);
    for (const value of ["0", "", "true", "yes"]) { process.env[FLAG] = value; expect(collabEnabled(), value).toBe(false); }
    delete process.env[FLAG];
    const app = mount();
    expect(mountedRoutes(app, () => true).filter((r) => r.path.startsWith("/api/collab"))).toEqual([]);
    expect(listening.count).toBe(0);
  });

  it("on (ONDEN_REALTIME_COLLAB=1): the channel's routes exist and the server listens for saves made elsewhere", () => {
    process.env[FLAG] = "1";
    expect(collabEnabled()).toBe(true);
    const routes = mountedRoutes(mount(), () => true).map((r) => `${r.method} ${r.path}`);
    expect(routes).toEqual(expect.arrayContaining([
      "POST /api/collab/notes/:nodeId/join", "GET /api/collab/notes/:nodeId/stream", "POST /api/collab/notes/:nodeId/updates",
      "POST /api/collab/notes/:nodeId/cursor", "POST /api/collab/notes/:nodeId/leave",
    ]));
    expect(listening.count).toBe(1);
  });

  it("the module is registered once, and registering changes nothing until the flag is on", () => {
    expect(MODULES.filter((m) => m.id === "collab")).toHaveLength(1);
    expect(collabModule.library).toBeUndefined(); // no per-workspace switch, no tag, no data
    expect(collabModule.agentTools).toBeUndefined();
  });
});
