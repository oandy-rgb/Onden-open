// Would an empty copy take this file? Answered by taking it, whole, into one: a second backend that keeps everything in memory
// and nothing in this browser (worker.ts, a temporary session opened empty), ended as soon as it has answered. The same code
// judges the file as the real take in, so a file it refuses never costs what this device holds.

import { BROWSER_APP_TEMP_PARAM } from "@onden/markdown";
import { DEVICE_FILE_EMPTY_PARAM } from "@onden/markdown/contract";
import { startWorkerClient, type JoinFileResult } from "../lib/browserAppWorker";
import { documentBaseUrl } from "../lib/documentAccess";

export async function tryFile(file: Blob, onProgress: (readBytes: number, totalBytes: number) => void): Promise<JoinFileResult> {
  const url = new URL("worker.js", documentBaseUrl());
  url.searchParams.set(BROWSER_APP_TEMP_PARAM, "1");
  url.searchParams.set(DEVICE_FILE_EMPTY_PARAM, "1");
  const client = startWorkerClient(url);
  try {
    await client.ready;
    return await client.joinFile(file, onProgress);
  } finally {
    client.end();
  }
}
