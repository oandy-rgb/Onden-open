// Vitest setupFile, and it must be the first one: it gives this worker process its own database and working directory before
// any other setup file or the test file reads them (helpers/workerDatabase.ts).
import { useWorkerSlot } from "./helpers/workerDatabase.js";

useWorkerSlot();
