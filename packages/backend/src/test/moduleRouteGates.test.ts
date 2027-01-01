// What a switchable module declares against what it really mounts (no database). A module with a switch has every write
// route under one of its `routePrefixes`, so the gate (modules/index.ts moduleWriteGate) answers it 409 while the module
// is off; the few writes that stay open are named by the module (`openWhileOff`) and listed here, so a new one is seen.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { MODULES, moduleWriteGate, type ModuleApp, type ModuleDefinition } from "../modules/index.js";

const SWITCHABLE = MODULES.filter((m) => m.library && !m.library.alwaysOn);

/** The routes the module itself mounts, without the gate mountModules puts before them. */
function mounted(mod: ModuleDefinition): { method: string; path: string }[] {
  const app: ModuleApp = new Hono();
  mod.registerRoutes?.(app);
  return app.routes;
}
const writes = (mod: ModuleDefinition) =>
  mounted(mod).filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method));
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
/** A request path for a route pattern. */
const concrete = (path: string) => path.replace(/:\w+/g, "x").replace(/\*/g, "x");

describe("module route gates", () => {
  it("has every write route of a switchable module under one of its routePrefixes", () => {
    const uncovered = SWITCHABLE.flatMap((mod) => writes(mod)
      .filter((r) => !mod.routePrefixes?.some((prefix) => under(r.path, prefix)))
      .map((r) => `${mod.id}: ${r.method} ${r.path}`));
    expect(uncovered).toEqual([]);
  });

  it("declares no prefix it mounts nothing under", () => {
    const empty = SWITCHABLE.flatMap((mod) => (mod.routePrefixes ?? [])
      .filter((prefix) => !mounted(mod).some((r) => under(r.path, prefix)))
      .map((prefix) => `${mod.id}: ${prefix}`));
    expect(empty).toEqual([]);
  });

  it("leaves only these writes open while the module is off", async () => {
    const open: string[] = [];
    for (const mod of SWITCHABLE) {
      const gate = moduleWriteGate(mod, async () => false);
      for (const { method, path } of writes(mod)) {
        const app = new Hono();
        app.use("*", gate);
        app.all("*", (c) => c.body(null, 204));
        const verb = method === "ALL" ? "POST" : method;
        const res = await app.request(concrete(path), { method: verb });
        if (res.status !== 409) open.push(`${mod.id}: ${verb} ${path}`);
      }
    }
    expect([...new Set(open)].sort()).toEqual([
      "ai: POST /api/ai/credentials/:id/test",
      "ai: POST /api/ai/credentials/test",
      "website: POST /api/site/take-down",
      "website: POST /api/snapshots/:snapshotId/remove",
    ]);
  });
});
