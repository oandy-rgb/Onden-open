// What the multi-process tests of the owner's own devices share (peerJoinTwoProcess, peerHubRestoreThreeProcess, …): a free port, waiting for a process to answer,
// a person's browser on one server (it keeps the sign-in cookie), and the environment a centre runs with. Each test starts its own processes.
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { expect } from "vitest";
import { UNFINISHED_TRANSPORT_TEST } from "../../services/peerAdmission.js";

export const PASSWORD = "a long password for the owner";

/** The variables that keep a child's backend from thinking it runs under this test runner, keep its log short, and have it say which port it got (announcePort.mjs). */
export const QUIET_CHILD = {
  VITEST: "", VITEST_WORKER_ID: "", ONDEN_TEST_DB_KEEP: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn",
  NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${new URL("./announcePort.mjs", import.meta.url).href}`].filter(Boolean).join(" "),
};

/** The transport switched on in a throwaway process: ONDEN_PEER_TRANSPORT, and the startup guard's test-only variable for the time before batches 1–6 of the
 *  permanent-delete redesign are merged (services/peerAdmission.ts UNFINISHED_TRANSPORT_TEST; never set on a server or a device). */
export const TRANSPORT_ON_IN_TEST = { ONDEN_PEER_TRANSPORT: "1", [UNFINISHED_TRANSPORT_TEST.name]: UNFINISHED_TRANSPORT_TEST.value };

export async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

/** Another program holds the port a test chose for its process (freePort lets go of it before the process starts, and another test file can get it). */
export class PortTaken extends Error {}

/** `start` on a port of this machine that was free, and on another one while the port turns out to be taken. For a process nothing knows the address of yet. */
export async function onAFreePort<T>(start: (port: number) => Promise<T>): Promise<{ port: number; started: T }> {
  for (let attempt = 1; ; attempt++) {
    const port = await freePort();
    try { return { port, started: await start(port) }; } catch (error) { if (!(error instanceof PortTaken) || attempt === 3) throw error; }
  }
}

/** Until `proc` (started with QUIET_CHILD, its output collected in `log`) answers at `base`. An answer on that port before `proc` says it listens there is
 *  another program's, and is not asked for. */
export async function waitForHealth(base: string, proc: ChildProcess, log: string[]): Promise<void> {
  const port = new URL(base).port;
  const said = (what: "listening" | "taken") => log.join("").includes(`[test-server] ${what} ${port}\n`);
  const end = Date.now() + 600_000;
  while (Date.now() < end) {
    if (said("taken")) {
      proc.kill("SIGKILL");
      throw new PortTaken(`another program holds port ${port}`);
    }
    // PGlite's start-up failure prints its whole wasm module on one line: the lines around it say what went wrong
    if (proc.exitCode !== null) throw new Error(`the process left (${proc.exitCode}):\n${log.join("").split("\n").filter((l) => l.length < 2000).join("\n").slice(-4000)}`);
    if (said("listening")) {
      try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* not answering yet */ }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no answer from ${base}:\n${log.join("").slice(-4000)}`);
}

/** The variables that say where a centre listens and is reached. */
export function centreAddressOf(port: number) {
  const base = `http://127.0.0.1:${port}`;
  return { PORT: String(port), BETTER_AUTH_URL: base, CORS_ORIGIN: base };
}

/** A centre's environment (server.ts; not "test": server.ts does not boot under NODE_ENV=test), listening on `port` of this machine only. */
export function centreEnvOf(port: number): NodeJS.ProcessEnv {
  return {
    ...process.env, ...QUIET_CHILD, ...TRANSPORT_ON_IN_TEST, ...centreAddressOf(port),
    NODE_ENV: "development", ONDEN_LISTEN_HOST: "127.0.0.1",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), ONDEN_SIGNUP: "first-only",
  };
}

/** A person's browser on one server: keeps the sign-in cookie. */
export class Browser {
  private cookies = new Map<string, string>();
  constructor(readonly base: string) {}
  /** `raw`: a body sent as it is (a snapshot file), instead of `body` as JSON. */
  async call(path: string, init: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
    const res = await fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(path.startsWith("/api/auth/") ? { origin: this.base } : {}),
        ...init.headers,
      },
      body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair!.indexOf("="); this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1)); }
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  }
  async upload(path: string, name: string, bytes: Uint8Array) {
    const form = new FormData();
    form.append("file", new File([Uint8Array.from(bytes)], name));
    const res = await fetch(`${this.base}${path}`, {
      method: "POST",
      headers: { ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), origin: this.base },
      body: form,
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair!.indexOf("="); this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1)); }
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  }
  async signUp(email: string) {
    const res = await this.call("/api/auth/sign-up/email", { method: "POST", body: { email, password: PASSWORD, name: "Owner" } });
    expect(res.status, res.text).toBe(200);
    expect((await this.call("/api/bootstrap")).status).toBe(200); // the first request as the person makes their actor (the owner: first sign-up)
  }
  /** A ticket of a fresh confirmation (POST /api/fresh-proof) for `purpose`, with the owner's password. */
  async ticket(purpose: "admit_node" | "snapshot_export"): Promise<string> {
    const res = await this.call("/api/fresh-proof", { method: "POST", body: { purpose, evidence: { kind: "password", password: PASSWORD } } });
    expect(res.status, res.text).toBe(200);
    return res.json.ticket as string;
  }
}

/** What the gate answers a step it does not let through: a code the device's schedule does not know, so it stops until an exchange by hand goes through. */
export const GATE_CLOSED = "test_gate_closed";
/** The three requests of one exchange, in order. */
export const EXCHANGE_STEPS: ReadonlySet<string> = new Set(["/api/peer/have", "/api/peer/pull", "/api/peer/push"]);
/** For a proxy between a device and its centre: exchanges go through only while the test asks for one. The device also exchanges by itself
 *  (services/peerSchedule.ts), which would take a fault meant for the test's exchange or bring what a refusal kept out.
 *  An exchange is let through whole or not at all, by whether the gate was open at its first step. One of the schedule's that starts while the gate is open
 *  goes through as well: the device runs one at a time, so the test's then follows it. (The gate once let through only the first to come; that was now and
 *  then the schedule's, and the test's own was refused.)
 *    const res = await gate.during(() => device.call("/api/peer/hub/exchange", { method: "POST" })); */
export class ExchangeGate {
  private open = false;
  private through = false;
  async during<T>(press: () => Promise<T>): Promise<T> {
    this.open = true;
    try { return await press(); } finally { this.open = this.through = false; }
  }
  /** Whether a request the proxy got may go on to the centre (a request that is no step of an exchange always may). */
  lets(path: string): boolean {
    if (!EXCHANGE_STEPS.has(path)) return true;
    if (path === "/api/peer/have") this.through = this.open;
    return this.through;
  }
}
