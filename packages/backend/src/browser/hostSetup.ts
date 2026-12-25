// What the backend needs installed before it is first used on a host that is not Node
// (docs/architecture/portable-backend.md §5). Imported right after env.ts, before the app.

import { createSerialContextProvider, useContextProvider } from "../requestContext.js";
import { useMigrationSource } from "../dbMigrations.js";
import { useJobRunner } from "../backgroundJobs.js";
import migrationFiles from "virtual:migrations";
import { createHostQueue } from "./hostQueue.js";

useContextProvider(createSerialContextProvider());
useMigrationSource(async () => migrationFiles.map(([version, sql]) => ({ version, sql })));

/** Requests, periodic jobs, saving a copy and the work a request starts all run through this one queue. */
export const hostQueue = createHostQueue();
export const workerQueue = hostQueue.queue;
useJobRunner((job) => workerQueue.run(job));
