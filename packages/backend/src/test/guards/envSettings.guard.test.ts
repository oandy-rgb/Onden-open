// `.env.example`, `compose.yaml` and the variables the programs read agree. A setting written in `.env` reaches a container only
// when compose.yaml names it, so one that is documented and not passed does nothing, and says nothing.
//
// Four rules: (1) what compose takes from `.env` (`${NAME}`) is in .env.example; (2) what .env.example offers, compose takes;
// (3) what compose gives a service, that service reads; (4) what the backend reads, compose gives it or NOT_SET_BY_COMPOSE says why not.

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** The product source files under `dir` (no tests). */
const sources = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
  const path = `${dir}/${entry.name}`;
  if (entry.isDirectory()) return entry.name === "test" || entry.name === "node_modules" ? [] : sources(path);
  return /\.(ts|tsx|astro)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
});

/** The variables one file's text names by a literal: `config.str/int/is("X")`, `env.X`, `env["X"]` and `const { X } = env`. */
function literalNames(text: string): string[] {
  return [
    ...[...text.matchAll(/config\.(?:str|int|is)\(\s*["']([A-Z0-9_]+)["']/g)].map((m) => m[1]!),
    ...[...text.matchAll(/\benv(?:\.|\[["'])([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!),
    ...[...text.matchAll(/\{([^{}]*)\}\s*=\s*(?:process\.env\b|env\b|processEnv\(\))/g)]
      .flatMap((m) => m[1]!.split(",").map((part) => part.split(/[:=]/)[0]!.trim()).filter((name) => /^[A-Z][A-Z0-9_]+$/.test(name))),
  ];
}

/** The variables the code under `dir` names: by a literal, or by a name kept in a constant
 *  (`const X_VAR = "X"`, `const GATE = { name: "X" }`) that one of the config readers is given. */
function namesRead(dir: string): Set<string> {
  const texts = sources(dir).map(read);
  const all = texts.join("\n");
  const names = new Set<string>();
  for (const text of texts) {
    for (const name of literalNames(text)) names.add(name);
    for (const [, constant] of text.matchAll(/config\.(?:str|int|is)\(\s*([A-Z][A-Z0-9_]+)\b/g)) {
      const value = new RegExp(`\\b${constant}\\b[^=;\\n]*=\\s*(?:\\{\\s*name:\\s*)?["']([A-Z0-9_]+)["']`).exec(all)?.[1];
      expect(value, `the variable name behind ${constant}`).toBeDefined();
      names.add(value!);
    }
  }
  return names;
}

/** compose.yaml's services: for each, the variables its `environment:` sets. */
function composeEnvironment(compose: string): Map<string, string[]> {
  const services = new Map<string, string[]>();
  let service = "", inServices = false, inEnvironment = false;
  for (const line of compose.split("\n")) {
    if (/^\S/.test(line)) { inServices = line.startsWith("services:"); continue; }
    if (!inServices || /^\s*(#|$)/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 2) { service = line.trim().replace(/:$/, ""); services.set(service, []); }
    if (indent <= 4) inEnvironment = line.trim() === "environment:";
    else if (inEnvironment && indent === 6) services.get(service)!.push(line.trim().split(":")[0]!);
  }
  return services;
}

/** The names compose.yaml takes from `.env` or the shell (comments left out). */
const takenFromEnv = (compose: string) => new Set([...compose.replace(/^\s*#.*$/gm, "").matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]!));

/** The names .env.example offers: `NAME=value`, commented out or not. */
const offered = (example: string) => new Set([...example.matchAll(/^(?:# ?)?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!));

/** Read by the backend and not set by compose.yaml, each with why. */
// ratchet:list envNotSetByCompose
const NOT_SET_BY_COMPOSE: Record<string, string> = {
  NODE_ENV: "the server image sets it",
  ONDEN_DB_DRIVER: "desktop app and browser version (PGlite); compose runs Postgres",
  ONDEN_PGLITE_DIR: "desktop app and browser version",
  ONDEN_PGLITE_SNAPSHOT: "desktop app and browser version",
  ONDEN_DESKTOP_DATA_DIR: "desktop app",
  ONDEN_MODEL_DIR: "running from source; compose keeps the models in its hf_cache volume",
  ONDEN_LISTEN_HOST: "desktop app; in compose the frontend and nginx must reach the backend",
  ONDEN_BROWSER_APP: "browser version",
  ONDEN_SEARCH_ENGINE: "forces a search engine in tests; the database decides otherwise",
  ALLOW_NATIVE_BYPASS: "development only, ignored in production",
  SAFE_FETCH_ALLOW_PRIVATE: "tests only, ignored in production",
  ONDEN_FORBID_UNSTAMPED_WRITES: "tests only",
  ONDEN_FORBID_POOL_QUERY_IN_TRANSACTION: "tests only",
  ONDEN_TEST_DISABLE_PEER_SCHEDULE: "tests only",
  ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: "tests of the unfinished sync transport",
  ONDEN_TEST_LATE_LABEL: "tests of the permanent-delete batches",
  ONDEN_TEST_LATE_ROWS: "tests of the permanent-delete batches",
  PG_POOL_MAX: "tuning knob, the default fits compose's one Postgres",
  PG_CONNECT_TIMEOUT_MS: "tuning knob",
  PG_STATEMENT_TIMEOUT_MS: "tuning knob",
  ONDEN_WRITE_LOCK_WAIT_MS: "tuning knob",
  BOOTSTRAP_NODE_LIMIT: "tuning knob",
  RATE_LIMIT_BACKEND: "for several backend replicas; compose runs one",
  EVENT_PRUNE_EXPERIMENTAL: "experiment, not offered to self-hosters",
  LOG_LEVEL: "for debugging from source",
  LOG_FORMAT: "for debugging from source",
  ONDEN_AGENT_SESSIONS: "switch for test copies of a server (docs/agents/peer-test-centre.md)",
  ONDEN_AI_BASE_URL_OVERRIDE: "testing only: it would send every saved API key to one address",
  ONDEN_ANTHROPIC_BASE_URL: "old name of ONDEN_AI_BASE_URL_OVERRIDE",
  GITHUB_PAGES_TOKEN: "compose passes GITHUB_TOKEN, which serves the same",
  GITHUB_BACKUP_TOKEN: "GitHub note backup is not offered under compose: turning it on would start sending notes out",
  GITHUB_BACKUP_REPO: "as GITHUB_BACKUP_TOKEN",
  GITHUB_BACKUP_BRANCH: "as GITHUB_BACKUP_TOKEN",
  GITHUB_BACKUP_PATH_PREFIX: "as GITHUB_BACKUP_TOKEN",
};

describe("environment settings", () => {
  const compose = read("compose.yaml");
  const example = read(".env.example");
  const services = composeEnvironment(compose);
  const backend = namesRead("packages/backend/src");

  it("sees a name in either quote and taken apart from the environment", () => {
    expect(literalNames("config.str('A_1'); env['B_2']; const { C_3, D_4: d, E_5 = 'x' } = process.env;").sort())
      .toEqual(["A_1", "B_2", "C_3", "D_4", "E_5"]);
  });

  it("documents in .env.example everything compose.yaml takes from it", () => {
    expect([...takenFromEnv(compose)].filter((name) => !offered(example).has(name))).toEqual([]);
  });

  it("offers nothing in .env.example that compose.yaml does not take", () => {
    expect([...offered(example)].filter((name) => !takenFromEnv(compose).has(name)), "setting these in .env does nothing").toEqual([]);
  });

  it("gives each service only variables it reads", () => {
    const backup = read("docker/backup/run.sh");
    const caddy = read("docker/caddy/Caddyfile");
    const readers: Record<string, (name: string) => boolean> = {
      backend: (name) => backend.has(name),
      // HOST and PORT are read by the server Astro builds (@astrojs/node).
      frontend: (name) => name === "HOST" || name === "PORT" || namesRead("packages/frontend/src").has(name),
      // The database image and pg_dump read their own.
      postgres: (name) => name.startsWith("POSTGRES_"),
      backup: (name) => name === "PGPASSWORD" || backup.includes(`\${${name}`),
      caddy: (name) => caddy.includes(`{$${name}}`),
    };
    const unread = [...services].flatMap(([service, names]) => names.filter((name) => !readers[service]?.(name)).map((name) => `${service}: ${name}`));
    expect(unread).toEqual([]);
  });

  it("gives the backend everything it reads, or says why not", () => {
    const given = new Set(services.get("backend"));
    expect(given.size, "compose.yaml's backend environment was read").toBeGreaterThan(10);
    expect([...backend].filter((name) => !given.has(name) && !(name in NOT_SET_BY_COMPOSE)).sort(), "pass it in compose.yaml and offer it in .env.example").toEqual([]);
    expect(Object.keys(NOT_SET_BY_COMPOSE).filter((name) => !backend.has(name) || given.has(name)), "stale reasons").toEqual([]);
  });
});
