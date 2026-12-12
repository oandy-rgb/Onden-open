// The Android shell's local edition keeps its database in the WebView's storage for one web origin
// (docs/research/shell-node-storage-2026-12-09.md §2). That origin comes from capacitor.config.ts: the scheme, the host
// (Capacitor's default "localhost") and no remote server.url. Change any of them and the next app update opens an empty
// store next to the old one: the notes look gone. So they are pinned here; moving them needs a migration plan first.
import { afterEach, describe, expect, it, vi } from "vitest";

async function configFor(edition: string) {
  vi.stubEnv("ONDEN_SHELL_EDITION", edition);
  vi.resetModules();
  return (await import("../../../capacitor.config")).default;
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("the local edition's web origin stays http://localhost", () => {
  it("local edition: its own app id, the browser app's pages, scheme http, Capacitor's default host, no remote url", async () => {
    const config = await configFor("local");
    expect(config.appId).toBe("com.onden.local");
    expect(config.webDir).toBe("dist-browser");
    expect(config.server?.androidScheme).toBe("http");
    expect(config.server?.hostname).toBeUndefined();
    expect(config.server?.url).toBeUndefined();
  });

  it("server edition (the real app) keeps the same origin too: its local mirror lives there", async () => {
    const config = await configFor("server");
    expect(config.appId).toBe("com.onden.app");
    expect(config.server?.androidScheme).toBe("http");
    expect(config.server?.hostname).toBeUndefined();
    expect(config.server?.url).toBeUndefined();
  });
});
