import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/api";
import { setLocalHostOpening } from "../lib/localOnlyStatus";
import { classifyWriteFailure } from "../lib/data/writeErrors";

afterEach(() => { setLocalHostOpening(false); vi.unstubAllGlobals(); });

it("while the backend in this browser is opening, no change leaves the page, and a read does", async () => {
  const fetchMock = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  setLocalHostOpening(true);
  const changes: [string, RequestInit][] = [
    ["/api/nodes/n", { method: "PATCH", body: "{}" }],
    ["/api/nodes/n", { method: "PUT", body: "{}" }],
    ["/api/nodes/n", { method: "DELETE" }],
    ["/api/nodes", { method: "POST", body: "{}", headers: { "Idempotency-Key": "k" } }],
  ];
  for (const [path, init] of changes) {
    const error = await apiFetch(path, init).catch((e: unknown) => e);
    expect(classifyWriteFailure(error)).toBe("retryable"); // a queued change keeps its place and is sent once it is ready
  }
  expect(fetchMock).not.toHaveBeenCalled();
  await apiFetch("/api/nodes/n");
  await apiFetch("/api/nodes/search", { method: "POST", body: "{}" }); // a read that carries a body
  expect(fetchMock).toHaveBeenCalledTimes(2);
  setLocalHostOpening(false);
  await apiFetch("/api/nodes/n", { method: "PATCH", body: "{}" });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
