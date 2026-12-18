// Loaded with `--import` before a backend's own entry in a test that runs the backend as its own process (peerKillChaos.integration.test.ts: the centre and the
// desktop devices): the check that the stored form is a function of what is read (canonicalStoreCore.ts), on that process's database, asked over its IPC channel:
//   { type: "canonical-store:check", id }   → { type: "canonical-store:answer", id, rows, units, total, problems } or { …, error }
//   fork(entry, args, { execArgv: ["--import", tsx, "--import", pathToFileURL(thisFile).href] })
type Ask = { type: string; id: string };
process.on("message", (message: unknown) => {
  const ask = message as Ask | null;
  if (!ask || typeof ask !== "object" || ask.type !== "canonical-store:check") return;
  void (async () => {
    const { getWorkspaceId } = await import("../../db.js");
    const { canonicalStoreCheck } = await import("./canonicalStoreCore.js");
    return canonicalStoreCheck(await getWorkspaceId());
  })().then(
    (report) => process.send?.({ type: "canonical-store:answer", id: ask.id, ...report }),
    (err: unknown) => process.send?.({ type: "canonical-store:answer", id: ask.id, error: err instanceof Error ? err.stack ?? err.message : String(err) }),
  );
});
