// `npm run mutation:gate:selftest`: tests of the gate's own tooling (the negative controls). It copies scripts/mutationGateFixture
// into a throw-away git repo under the repo root (so node_modules resolves), commits a base, makes a change, and runs the REAL
// gate (scripts/mutationGate.mjs, real Stryker, real vitest) against it:
//   1. a change that adds a condition no test pins            → the gate FAILS, and names the line
//   2. the same change with a test that kills it              → the gate PASSES
//   3. a change in a file outside the hot list                → the gate SKIPS, in seconds, and says so
//   4. the survivor of 1 with an explained exception          → PASSES (and only that exact mutant is excused)
//   5. a new file inside a protected scope, not on the list   → FAILS (a new file cannot be silently unprotected)
//   6. a hot-list entry whose file was renamed away           → FAILS (the list cannot rot into "nothing to mutate")
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const gate = join(here, "mutationGate.mjs");
const work = mkdtempSync(join(repoRoot, ".mutation-gate-selftest-"));
const sh = (cmd, ...a) => execFileSync(cmd, a, { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n${detail}`}`);
  if (!ok) failures++;
};

const runGate = (base, extra = []) => {
  const t = Date.now();
  const r = spawnSync("node", [gate, "--root", work, "--base", base, "--hot", "hot.json", "--exceptions", "exceptions.json", ...extra], { cwd: work, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, seconds: (Date.now() - t) / 1000 };
};
const commit = (msg) => {
  sh("git", "add", "-A");
  sh("git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg);
  return sh("git", "rev-parse", "HEAD").trim();
};
const edit = (file, from, to) => {
  const p = join(work, file);
  const text = readFileSync(p, "utf8");
  if (!text.includes(from)) throw new Error(`self-test fixture changed: ${from} not in ${file}`);
  writeFileSync(p, text.replace(from, to));
};
const reset = (sha) => sh("git", "reset", "-q", "--hard", sha);

try {
  cpSync(join(here, "mutationGateFixture"), work, { recursive: true });
  writeFileSync(join(work, "exceptions.json"), '{ "exceptions": {} }\n');
  sh("git", "init", "-q");
  const base = commit("base");

  // 1. an untested condition fails
  edit("src/rule.ts", "  if (a.stamp > b.stamp)", '  if (a.id === "pinned") return "a";\n  if (a.stamp > b.stamp)');
  const untested = commit("pinned, no test");
  const one = runGate(base);
  check("1. a changed condition with no test fails the gate", one.status === 1 && /src\/rule\.ts:\d+/.test(one.out) && /"src\/rule\.ts \|/.test(one.out), one.out.slice(-1500));

  // 4. the same survivors, each explained, pass; one missing explanation fails again
  const keys = [...one.out.matchAll(/^ {2}"(src\/rule\.ts \| .*)"$/gm)].map((m) => m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  writeFileSync(join(work, "exceptions.json"), JSON.stringify({ exceptions: Object.fromEntries(keys.map((k) => [k, "self-test: pretend equivalent"])) }));
  const excused = runGate(base);
  check("4. the survivors of 1, each in the exception list, pass", keys.length > 0 && excused.status === 0, excused.out.slice(-1500));
  writeFileSync(join(work, "exceptions.json"), JSON.stringify({ exceptions: Object.fromEntries(keys.slice(1).map((k) => [k, "self-test"])) }));
  const oneMissing = runGate(base);
  check("4b. one unexplained mutant is enough to fail", keys.length > 1 ? oneMissing.status === 1 : true, oneMissing.out.slice(-800));
  writeFileSync(join(work, "exceptions.json"), '{ "exceptions": {} }\n');

  // 2. the same change with a killing test passes
  writeFileSync(
    join(work, "src/rule.check.ts"),
    `${readFileSync(join(work, "src/rule.check.ts"), "utf8")}\nit("a pinned write wins whatever the stamps", () => {\n  expect(winner({ stamp: 1, id: "pinned" }, { stamp: 9, id: "z" })).toBe("a");\n  expect(winner({ stamp: 1, id: "x" }, { stamp: 9, id: "pinned" })).toBe("b");\n});\n`,
  );
  commit("pinned, with test");
  const two = runGate(base);
  check("2. the same change with a test that kills it passes", two.status === 0 && /通過/.test(two.out), two.out.slice(-1500));

  // 3. outside the list: skipped, fast
  reset(base);
  edit("src/other.ts", '"many"', '"lots"');
  commit("other");
  const three = runGate(base);
  check("3. a change outside the list is skipped and says so", three.status === 0 && /略過/.test(three.out) && three.seconds < 10, `${three.seconds}s\n${three.out}`);

  // 5. a new file in a protected scope that is on no list
  reset(base);
  writeFileSync(join(work, "src/fresh.ts"), "export const fresh = (n: number) => n + 1;\n");
  commit("fresh");
  const five = runGate(base);
  check("5. a new file in a protected scope, on no list, fails", five.status === 1 && /fresh\.ts/.test(five.out), five.out);

  // 6. a hot entry whose file moved away
  reset(base);
  sh("git", "mv", "src/rule.ts", "src/rule2.ts");
  edit("src/rule.check.ts", './rule"', './rule2"');
  commit("rename");
  const six = runGate(base);
  check("6. a hot-list entry whose file was renamed fails", six.status === 1 && /找不到任何檔案/.test(six.out), six.out);
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (failures) {
  console.error(`${failures} 個負向對照失敗：閘門本身有問題。`);
  process.exit(1);
}
console.log("負向對照全部符合預期。");
