// Loaded with `--import` before a backend's own entry in the two-process proof of §2.13 (dutyTwoProcess.integration.test.ts): the same backend, with what
// leaves the process caught at its last step.
//   web push     web-push's sendNotification (services/webPush.ts calls it through the module's object) records the push instead of sending it
//   GitHub       Octokit asks globalThis.fetch for every request: a request to api.github.com goes to the test's fake repository (ONDEN_TEST_FAKE_GITHUB),
//                which both processes share, so a commit made from either is counted in one place
// and it answers the test over the process's IPC channel:
//   { type: "duty-proof:reminders", at }   one pass of the lock-screen reminders at the simulated moment `at`, through the same duty rule the job's every
//                                          pass goes through (modules/tasks/pushReminders.ts startPushReminders); answers the pushes this pass made
//   { type: "duty-proof:backups" }         this node's GitHub backup intents: note, status, attempts
//   fork(entry, args, { execArgv: ["--import", tsx, "--import", pathToFileURL(thisFile).href], env: { ONDEN_TEST_FAKE_GITHUB: "http://127.0.0.1:…" } })
import webpush from "web-push";

type Pushed = { endpoint: string; tag: string };
let pushed: Pushed[] = [];
(webpush as unknown as { sendNotification: unknown }).sendNotification = async (target: { endpoint: string }, payload: string) => {
  pushed.push({ endpoint: target.endpoint, tag: (JSON.parse(payload) as { tag: string }).tag });
  return { statusCode: 201, body: "", headers: {} };
};

const fakeGithub = process.env.ONDEN_TEST_FAKE_GITHUB;
const realFetch = globalThis.fetch;
globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (fakeGithub && url.startsWith("https://api.github.com/")) return realFetch(`${fakeGithub}${url.slice("https://api.github.com".length)}`, init);
  return realFetch(input, init);
};

type Ask = { type: string; id: string; at?: string };
process.on("message", (message: unknown) => {
  const ask = message as Ask | null;
  if (!ask || typeof ask !== "object" || typeof ask.type !== "string" || !ask.type.startsWith("duty-proof:")) return;
  void answer(ask).then(
    (body) => process.send?.({ type: "duty-proof:answer", id: ask.id, ...body }),
    (err: unknown) => process.send?.({ type: "duty-proof:answer", id: ask.id, error: err instanceof Error ? err.stack ?? err.message : String(err) }),
  );
});

async function answer(ask: Ask): Promise<Record<string, unknown>> {
  if (ask.type === "duty-proof:reminders") {
    const { onlyOnDuty } = await import("../../services/dutyNode.js");
    const { drainPushReminders } = await import("../../modules/tasks/pushReminders.js");
    pushed = [];
    await onlyOnDuty(async () => { await drainPushReminders({ at: new Date(ask.at!) }); })();
    return { pushed };
  }
  if (ask.type === "duty-proof:backups") {
    const { pool } = await import("../../db.js");
    const rows = (await pool.query<{ note: string; status: string; attempts: number }>(
      `SELECT payload->>'node_id' AS note, status, attempts FROM outbox WHERE effect_kind = 'github_backup' ORDER BY id`)).rows;
    return { rows };
  }
  throw new Error(`no such question: ${ask.type}`);
}
