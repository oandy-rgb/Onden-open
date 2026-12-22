import { EtagMismatch } from "pmtiles";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));
vi.mock("../../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api")>()), apiFetch: apiFetchMock }));

import { BasemapSource } from "./basemapSource";

function answer(status: number, bytes: number, etag: string) {
  return new Response(new Uint8Array(bytes), { status, headers: { ETag: etag, "Content-Length": String(bytes) } });
}

describe("base map parts while the file may be swapped on the server", () => {
  beforeEach(() => apiFetchMock.mockReset());

  it("a part of the same file is returned as that part", async () => {
    apiFetchMock.mockResolvedValue(answer(206, 64, '"a"'));
    const part = await new BasemapSource().getBytes(100, 64, undefined, '"a"');
    expect(part.data.byteLength).toBe(64);
    expect(part.etag).toBe('"a"');
    expect(apiFetchMock.mock.calls[0][1].headers).toMatchObject({ Range: "bytes=100-163", "If-Range": '"a"' });
  });

  it("a small file sent whole for the first read is still a part", async () => {
    apiFetchMock.mockResolvedValue(answer(200, 40, '"a"'));
    const part = await new BasemapSource().getBytes(0, 16384);
    expect(part.data.byteLength).toBe(40);
  });

  it("a replaced file (whole file sent back for a part) asks the library to read the header again", async () => {
    apiFetchMock.mockResolvedValue(answer(200, 5000, '"b"'));
    await expect(new BasemapSource().getBytes(100, 64, undefined, '"a"')).rejects.toBeInstanceOf(EtagMismatch);
  });

  it("a different ETag on a part also counts as replaced", async () => {
    apiFetchMock.mockResolvedValue(answer(206, 64, '"b"'));
    await expect(new BasemapSource().getBytes(100, 64, undefined, '"a"')).rejects.toBeInstanceOf(EtagMismatch);
  });
});
