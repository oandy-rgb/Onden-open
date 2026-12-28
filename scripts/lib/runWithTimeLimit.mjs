// Runs a command with a time limit on the whole process tree, for scripts/repeat-changed-tests.sh.
//   node scripts/lib/runWithTimeLimit.mjs <seconds> <command> [args...]
// The output is passed on as it comes. When the command is still running after <seconds>, its process group is killed (vitest's
// workers included: a thread stuck in a loop ignores everything gentler), the last 200 lines are printed again and the exit
// code is 124. Otherwise the exit code is the command's. A node script rather than coreutils `timeout`: macOS has none.
import { spawn } from "node:child_process";

const TAIL_LINES = 200;
const [seconds, command, ...args] = process.argv.slice(2);
if (!(Number(seconds) > 0) || !command) {
  console.error("usage: runWithTimeLimit.mjs <seconds> <command> [args...]");
  process.exit(2);
}

const child = spawn(command, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
const tail = [];
let partial = "";
const keep = (chunk) => {
  const lines = (partial + chunk).split("\n");
  partial = lines.pop();
  tail.push(...lines);
  tail.splice(0, tail.length - TAIL_LINES);
};
for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  from.setEncoding("utf8");
  from.on("data", (chunk) => { to.write(chunk); keep(chunk); });
}

const killTree = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } };
// The child is in a group of its own, so Ctrl-C or a cancelled job reaches only this process: pass it on.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { killTree(); process.exit(130); });

let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  killTree();
  // A grandchild that left the group would hold the pipes open for good: do not wait for them.
  setTimeout(finish, 5_000).unref();
}, Number(seconds) * 1000);

function finish(code) {
  clearTimeout(timer);
  if (timedOut) {
    const last = [...tail, partial].slice(-TAIL_LINES).join("\n");
    process.stdout.write(`\nTIMED OUT after ${seconds}s. The last ${TAIL_LINES} lines of output:\n${last}\n`, () => process.exit(124));
  } else process.exitCode = code ?? 1;
}
child.on("error", (error) => { console.error(error.message); finish(127); });
child.on("close", finish);
