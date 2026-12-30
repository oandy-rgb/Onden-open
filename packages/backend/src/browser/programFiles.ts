// The files the worker downloads before the database can start: the packaged database, PGlite's engine and its extensions
// (scripts/build-browser.mjs puts them beside worker.js). A phone that changes from Wi-Fi to mobile data drops every download
// that is running; PGlite asks for each file once and, when the engine's own file is the one dropped, never answers again.
// Here each of them is downloaded whole, tried again after a drop, and `lost` says when one is not coming.
// Docs: docs/architecture/browser-app.md §1.1.

/** Waits between one try and the next: long enough together for a phone to be back on another network. */
const WAITS_MS = [500, 1_500, 4_000, 8_000];
/** A try that receives nothing for this long is given up (a slow download that keeps arriving never is). */
const SILENCE_MS = 30_000;

/** Its kinds of file, directly beside the worker. */
const STARTS_WITH_IT = /^[\w-]+\.(bin|wasm|data)$/;
/** PGlite asks for it as it starts and only ever runs it to make a database from nothing, which the packaged database
 *  never does, so the build leaves it out. It is answered here: asked of the host it was a 404 on every start. */
const NEVER_SHIPPED = "initdb.wasm";
/** Only the background damage check uses it: the notes open without it. Every other file here is part of the database. */
const NOT_NEEDED_TO_OPEN = "amcheck.bin";

const after = (ms: number) => new Promise<void>((resolve) => { AbortSignal.timeout(ms).addEventListener("abort", () => resolve(), { once: true }); });

export type ProgramFiles = {
  /** `fetch` for the whole worker: a program file is answered whole or not at all, everything else goes through untouched. */
  fetch: typeof fetch;
  /** Rejects when a file the notes cannot open without could not be had; otherwise never settles. */
  lost: Promise<never>;
};

export function programFiles(folder: URL, download: typeof fetch, timing: { waitsMs: readonly number[]; silenceMs: number } = { waitsMs: WAITS_MS, silenceMs: SILENCE_MS }): ProgramFiles {
  let tellLost!: (error: Error) => void;
  const lost = new Promise<never>((_resolve, reject) => { tellLost = reject; });
  lost.catch(() => {}); // the start listens; a file that is lost with nobody listening is still an ordinary failed fetch

  const isProgramFile = (url: URL) => url.href.startsWith(folder.href) && STARTS_WITH_IT.test(url.pathname.slice(folder.pathname.length));

  /** `step`, or a failure when nothing has come of it in time. */
  const beforeSilence = <T>(step: Promise<T>) => Promise.race([step, after(timing.silenceMs).then((): never => { throw new Error("it went silent"); })]);

  /** The whole file, or the host's answer that it has none (4xx). */
  async function whole(url: URL): Promise<Response> {
    const request = new AbortController();
    try {
      const response = await beforeSilence(download(url, { credentials: "same-origin", signal: request.signal }));
      if (response.status >= 400 && response.status < 500) return response;
      if (!response.ok || !response.body) throw new Error(`answered ${response.status}`);
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      for (let part = await beforeSilence(reader.read()); !part.done; part = await beforeSilence(reader.read())) chunks.push(part.value);
      // The type stays: the engine is compiled only from an answer that says it is WebAssembly.
      return new Response(new Blob(chunks), { status: 200, headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" } });
    } finally {
      request.abort(); // a try that was given up lets go of its connection; one that ended has nothing left to stop
    }
  }

  async function untilItComes(url: URL): Promise<Response> {
    for (let tried = 0; ; tried++) {
      let why: string;
      let wait: number | undefined = timing.waitsMs[tried];
      try {
        const answer = await whole(url);
        if (answer.ok) return answer;
        why = `answered ${answer.status}`;
        wait = undefined; // asking again would not change that
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
      }
      if (wait === undefined) {
        const failure = new TypeError(`${url.pathname} could not be downloaded: ${why}`);
        if (!url.pathname.endsWith(`/${NOT_NEEDED_TO_OPEN}`)) tellLost(failure);
        throw failure;
      }
      await after(wait);
    }
  }

  return {
    lost,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, folder);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method !== "GET" || !isProgramFile(url)) return download(input, init);
      return url.pathname.endsWith(`/${NEVER_SHIPPED}`) ? Promise.resolve(new Response(null, { status: 404 })) : untilItComes(url);
    },
  };
}
