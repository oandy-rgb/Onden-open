// The harness of the multi-process tests, tried on itself: freePort lets go of the port before the server starts, so another program (a server of another test
// file) can be the one that answers there. waitForHealth accepts only the process it was given.
import { type ChildProcess, fork } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { freePort, onAFreePort, PortTaken, QUIET_CHILD, waitForHealth } from "./helpers/peerProcesses.js";

const dir = mkdtempSync(join(tmpdir(), "onden-harness-"));
// a server that answers /health, like the real one; it listens a moment after it starts, as the real one does after its migrations
const entry = join(dir, "server.mjs");
writeFileSync(entry, `import { createServer } from "node:http";
setTimeout(() => createServer((_, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1"), 500);`);

const procs: ChildProcess[] = [];
const strangers: Server[] = [];
const start = (port: number) => {
  const log: string[] = [];
  const proc = fork(entry, [], { env: { ...process.env, ...QUIET_CHILD, PORT: String(port) }, execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  proc.stdout!.on("data", (x: Buffer) => log.push(String(x))); proc.stderr!.on("data", (x: Buffer) => log.push(String(x)));
  procs.push(proc);
  return { proc, log };
};
const stranger = async (port: number) => {
  const server = createServer((_, res) => res.end("someone else"));
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  strangers.push(server);
};

afterAll(() => {
  for (const proc of procs) proc.kill("SIGKILL");
  for (const server of strangers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("waiting for a server the test started", () => {
  it("answers once that server listens", async () => {
    const port = await freePort();
    const { proc, log } = start(port);
    await waitForHealth(`http://127.0.0.1:${port}`, proc, log);
    expect(proc.exitCode).toBeNull();
  }, 30_000);

  it("does not take another program's answer on that port for it", async () => {
    const port = await freePort();
    await stranger(port);
    const { proc, log } = start(port);
    await expect(waitForHealth(`http://127.0.0.1:${port}`, proc, log)).rejects.toBeInstanceOf(PortTaken);
  }, 30_000);

  it("starts again on another port when the first one was taken", async () => {
    let first = 0;
    const { port } = await onAFreePort(async (port) => {
      if (!first) { first = port; await stranger(port); }
      const { proc, log } = start(port);
      await waitForHealth(`http://127.0.0.1:${port}`, proc, log);
    });
    expect(port).not.toBe(first);
  }, 30_000);
});
