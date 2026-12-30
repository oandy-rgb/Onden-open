// The worker's own downloads (browser/programFiles.ts): a drop is tried again, a file that never comes is told, and
// everything that is not a program file goes through untouched.
import { describe, expect, it } from "vitest";
import { programFiles } from "../browser/programFiles.js";

const FOLDER = new URL("https://notes.example/onden/");
const TIMING = { waitsMs: [1, 1], silenceMs: 40 };
const WASM = { headers: { "content-type": "application/wasm" } };

/** An answer whose body stops with an error after its first bytes: what a phone's change of network does to a download. */
const droppedHalfWay = () => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new Uint8Array([1, 2])); },
  pull(controller) { controller.error(new TypeError("network error")); },
}), WASM);
const sound = () => new Response(new Uint8Array([1, 2, 3, 4]), WASM);
/** Answers the given answers in turn (the last one for good) and keeps what was asked. */
function answering(...answers: Array<() => Response | Promise<Response>>) {
  const asked: string[] = [];
  const download = (async (input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    return answers[Math.min(asked.length, answers.length) - 1]!();
  }) as typeof fetch;
  return { asked, download };
}
const isLost = (lost: Promise<never>) => Promise.race([lost.then(() => false, () => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5))]);

describe("the files the worker downloads to start", () => {
  it("asks again after a drop half way, and answers the whole file with its type", async () => {
    const { asked, download } = answering(droppedHalfWay, () => Promise.reject(new TypeError("Failed to fetch")), sound);
    const files = programFiles(FOLDER, download, TIMING);
    const response = await files.fetch(new URL("pglite.wasm", FOLDER));
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3, 4]);
    expect(response.headers.get("content-type")).toBe("application/wasm");
    expect(asked).toHaveLength(3);
    expect(await isLost(files.lost)).toBe(false);
  });

  it("says the file is lost once every try is used up", async () => {
    const { asked, download } = answering(droppedHalfWay);
    const files = programFiles(FOLDER, download, TIMING);
    await expect(files.fetch("https://notes.example/onden/snapshot.bin")).rejects.toThrow("/onden/snapshot.bin could not be downloaded");
    expect(asked).toHaveLength(3);
    expect(await isLost(files.lost)).toBe(true);
  });

  it("counts an error page as a try that failed", async () => {
    const { download } = answering(() => new Response("later", { status: 503 }), sound);
    expect((await programFiles(FOLDER, download, TIMING).fetch(new URL("vector.bin", FOLDER))).status).toBe(200);
  });

  it("does not ask again for a file the host says it has not", async () => {
    const { asked, download } = answering(() => new Response("", { status: 404 }), sound);
    const files = programFiles(FOLDER, download, TIMING);
    await expect(files.fetch(new URL("vector.bin", FOLDER))).rejects.toThrow("answered 404");
    expect(asked).toHaveLength(1);
    expect(await isLost(files.lost)).toBe(true);
  });

  it("lets the notes open without the damage check's file: tried again like the others, never told as lost", async () => {
    const { asked, download } = answering(droppedHalfWay);
    const files = programFiles(FOLDER, download, TIMING);
    await expect(files.fetch(new URL("amcheck.bin", FOLDER))).rejects.toThrow("amcheck.bin could not be downloaded");
    expect(asked).toHaveLength(3);
    expect(await isLost(files.lost)).toBe(false);
  });

  it("gives up a try that goes silent, before the answer and in the middle of it", async () => {
    const silentBody = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } }), WASM);
    const never = () => new Promise<Response>(() => {});
    const { asked, download } = answering(never, silentBody, sound);
    const response = await programFiles(FOLDER, download, TIMING).fetch(new URL("pglite.data", FOLDER));
    expect((await response.arrayBuffer()).byteLength).toBe(4);
    expect(asked).toHaveLength(3);
  });

  it("never asks the host for initdb.wasm, which the build does not ship, and does not call it lost", async () => {
    const { asked, download } = answering(() => new Response("no", { status: 404 }));
    const files = programFiles(FOLDER, download, TIMING);
    expect((await files.fetch(new URL("initdb.wasm", FOLDER))).status).toBe(404);
    expect(asked).toHaveLength(0);
    expect(await isLost(files.lost)).toBe(false);
  });

  it("leaves everything else alone: one ask, its answer as it is, nothing told", async () => {
    for (const [input, init] of [
      ["https://notes.example/pglite.wasm"], ["https://other.example/onden/pglite.wasm"],
      ["https://notes.example/onden/ocr/engine.wasm"], ["https://notes.example/onden/api/sync"], [new URL("pglite.wasm", FOLDER), { method: "HEAD" }],
    ] as Array<[URL | string, RequestInit?]>) {
      const { asked, download } = answering(() => new Response("no", { status: 404 }));
      const files = programFiles(FOLDER, download, TIMING);
      expect((await files.fetch(input, init)).status, String(input)).toBe(404);
      expect(asked, String(input)).toHaveLength(1);
      expect(await isLost(files.lost)).toBe(false);
    }
  });
});
