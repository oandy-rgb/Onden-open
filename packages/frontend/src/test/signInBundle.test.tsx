// The sign-in page loads only the gate: server setup, LoginGate, the auth
// client. The workspace is its own chunk (components/BuilderWorkspace.tsx),
// fetched after the session is known (or early, on a device that was signed in
// here before). docs/archive/research/perf-logged-in-2026-10-21.md, section A.
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SRC = resolve(__dirname, "..");

/** Files reachable from `entry` through static import/export-from (not import()). */
function staticClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  const resolveSpec = (from: string, spec: string) => {
    const base = resolve(dirname(from), spec);
    return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]
      .find((c) => existsSync(c) && statSync(c).isFile());
  };
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file) || !/\.tsx?$/.test(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/^\s*(?:import|export)\s(?!type\s)[^;]*?from\s*["'](\.[^"']+)["']|^\s*import\s*["'](\.[^"']+)["']/gm)) {
      const next = resolveSpec(file, m[1] ?? m[2]);
      if (next) queue.push(next);
    }
  }
  return seen;
}

describe("what the sign-in page statically imports", () => {
  const closure = [...staticClosure(join(SRC, "AppRoot.tsx"))].map((f) => relative(SRC, f));

  it.each([
    "components/BuilderWorkspace.tsx",
    "lib/data/index.ts",
    "lib/appStore.ts",
    "settings/registry.tsx",
    "lib/localDb.ts",
    "components/KnowledgeWorkspace.tsx",
    // Only a device that asks to connect to another server needs it; it loads on use (components/BuilderApp).
    "components/ServerSetup.tsx",
    "components/InviteClaimGate.tsx",
  ])("does not include %s", (file) => {
    expect(closure).not.toContain(file);
  });

  it("does include the gate", () => {
    expect(closure).toEqual(expect.arrayContaining(["components/LoginGate.tsx", "lib/auth-client.ts"]));
  });
});

const loads = vi.hoisted(() => ({ workspace: vi.fn(), signedIn: false }));
/** The workspace chunk each test starts from. Mocked again before every test: vi.resetModules keeps a mock's evaluated
 *  module, and a test's own vi.doMock would stay for whichever test the shuffled order runs next. */
const workspaceChunk = () => {
  loads.workspace();
  return { default: () => <div>workspace</div>, confirmBuildRuns: async () => {} };
};
vi.mock("../components/LoginGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => (loads.signedIn ? <>{children}</> : <div>login form</div>),
}));
vi.mock("../components/ServerSetup", () => ({ default: () => null }));
vi.mock("../lib/api", () => ({
  shouldSkipServerSetup: () => true, getApiBase: () => "",
  // The boot watchdog listens for the server's build while the gate is up (components/BootWatchdog).
  setServerBuildListener: () => {}, setClientTooOldListener: () => {},
}));

describe("BuilderApp", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock("../components/BuilderWorkspace", workspaceChunk);
    loads.workspace.mockClear();
    loads.signedIn = false;
    localStorage.clear();
  });
  afterEach(() => { localStorage.clear(); });

  it("does not load the workspace for a signed-out visitor with no earlier sign-in", async () => {
    const { default: BuilderApp } = await import("../components/BuilderApp");
    render(<BuilderApp />);
    expect(await screen.findByText("login form")).toBeTruthy();
    expect(loads.workspace).not.toHaveBeenCalled();
  });

  it("starts loading the workspace at once on a device that was signed in here before", async () => {
    localStorage.setItem("onden_verified_account", JSON.stringify({ server: window.location.origin, userId: "u1" }));
    const { default: BuilderApp } = await import("../components/BuilderApp");
    render(<BuilderApp />);
    await waitFor(() => expect(loads.workspace).toHaveBeenCalledOnce());
    expect(screen.getByText("login form")).toBeTruthy();
  });

  it("shows the workspace once the gate lets it through", async () => {
    loads.signedIn = true;
    const { default: BuilderApp } = await import("../components/BuilderApp");
    render(<BuilderApp />);
    expect(await screen.findByText("workspace")).toBeTruthy();
  });

  // The page that runs reports so before the workspace opens the local copy (components/workspace/bootHooks
  // confirmBuildRuns); a copy opened first cannot be read by the older offline shell.
  it("does not mount the workspace until confirmBuildRuns has settled", async () => {
    let release = () => {};
    const confirm = vi.fn(() => new Promise<void>((done) => { release = done; }));
    vi.doMock("../components/BuilderWorkspace", () => ({ default: () => <div>workspace</div>, confirmBuildRuns: confirm }));
    loads.signedIn = true;
    const { default: BuilderApp } = await import("../components/BuilderApp");
    render(<BuilderApp />);
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    // React holds back a Suspense reveal for up to 300 ms, so give an unheld workspace time to appear.
    await act(() => new Promise((done) => setTimeout(done, 600)));
    expect(screen.queryByText("workspace")).toBeNull();
    release();
    expect(await screen.findByText("workspace")).toBeTruthy();
  });
});
