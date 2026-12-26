// The two local models as services/embedder.ts defines them, against a fake runtime: how each is loaded and what it
// is given. No model is downloaded or run.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setEmbedderForTest, getEmbedder, getPreviousEmbedder } from "../services/embedder.js";

const FOLDER = "bekko-embedding-v1-a25m-44f0b8af";
const useRuntime = (loader: () => Promise<unknown>) => __setEmbedderForTest(null, null, loader);

let root = "";
const env: { cacheDir: string; allowRemoteModels: boolean; localModelPath: string } = { cacheDir: "", allowRemoteModels: true, localModelPath: "" };
const loaded: Array<[string, string, unknown]> = [];
const inputs: Array<[string, unknown]> = [];
/** One token per character. */
const tokenizer = {
  encode: (text: string) => Array.from(text, (c) => c.codePointAt(0)!),
  decode: (ids: number[]) => String.fromCodePoint(...ids),
};
/** Set: a model that would not load is found whole on the disk (no test can write files with the pinned hashes). */
const disk = vi.hoisted(() => ({ whole: false }));
vi.mock("../services/modelFiles.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/modelFiles.js")>();
  return { ...actual, discardIfDamaged: async (...args: Parameters<typeof actual.discardIfDamaged>) => (disk.whole ? false : actual.discardIfDamaged(...args)) };
});
const fakeRuntime = {
  env,
  pipeline: async (task: string, model: string, options: unknown) => {
    loaded.push([task, model, options]);
    return Object.assign(async (text: string, how: unknown) => { inputs.push([text, how]); return { data: new Float32Array([1, 0]) }; }, { tokenizer });
  },
};
const put = async (path: string, size = 1) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), Buffer.alloc(size));
};

let mode: string | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onden-embed-"));
  env.cacheDir = root; // the default model directory is the runtime's own cache (compose.yaml keeps it)
  env.allowRemoteModels = true;
  loaded.length = 0;
  inputs.length = 0;
  mode = process.env.EMBEDDING_MODE;
  process.env.EMBEDDING_MODE = "local";
  useRuntime(async () => fakeRuntime);
});
afterEach(async () => {
  disk.whole = false;
  vi.restoreAllMocks();
  // What a test loaded is not the next one's (the tests run in any order).
  useRuntime(async () => fakeRuntime);
  await getEmbedder().unload?.();
  await getPreviousEmbedder()?.unload?.();
  if (mode === undefined) delete process.env.EMBEDDING_MODE;
  else process.env.EMBEDDING_MODE = mode;
  __setEmbedderForTest(null);
  await rm(root, { recursive: true, force: true });
});

describe("the current model", () => {
  it("is bekko, with its own table and distance", () => {
    expect(getEmbedder()).toMatchObject({ name: "bekko-embedding-v1-a25m", table: "node_embeddings_bekko", maxMeaningDistance: 0.65 });
  });

  it("is ready only once every file is there at its size", async () => {
    expect(await getEmbedder().ready()).toBe(false);
    expect(await getEmbedder().download!.status()).toEqual({ state: "absent", received: 0, total: 233_712_076 });
    await put(`${FOLDER}/tokenizer_config.json`, 46634); // one file at its size is not the model
    await put(`${FOLDER}/onnx/model.onnx`);
    expect(await getEmbedder().ready()).toBe(false);
  });

  it("gets the text as it is, from the folder on this server, and never fetches by itself", async () => {
    await getEmbedder().embed("找筆記", "query");
    await getEmbedder().embed("內文", "passage");
    expect(inputs).toEqual([["找筆記", { pooling: "mean", normalize: true }], ["內文", { pooling: "mean", normalize: true }]]);
    expect(loaded).toEqual([["feature-extraction", FOLDER, { local_files_only: true, dtype: "fp32" }]]);
    expect(env).toMatchObject({ allowRemoteModels: false, localModelPath: root });
  });
});

// A long note (a lecture PDF's text) at the model's own 8192-token limit needs about 5.1 GB to embed.
it("a long text is cut to the tokens each model is run with", async () => {
  const long = "筆".repeat(10_000);
  await getEmbedder().embed(long);
  expect(inputs.at(-1)![0]).toBe("筆".repeat(2048));
  await getEmbedder().embed("短的");
  expect(inputs.at(-1)![0]).toBe("短的");
  await getPreviousEmbedder()!.embed(long, "query");
  expect(inputs.at(-1)![0]).toBe(`query: ${"筆".repeat(505)}`);
});

it("several long notes at once are each cut, one text to a model call", async () => {
  await Promise.all(["甲", "乙", "丙"].map((c) => getEmbedder().embed(c.repeat(20_000))));
  expect(inputs.map(([text]) => text).sort()).toEqual(["甲", "乙", "丙"].map((c) => c.repeat(2048)).sort());
});

it("a model that will not load though its files are whole says so, and is not loaded again at every search", async () => {
  for (const [path, size] of [["config.json", 1749], ["tokenizer_config.json", 46634], ["tokenizer.json", 34363442], ["onnx/model.onnx", 199300251]] as const) {
    await put(`${FOLDER}/${path}`, 0);
    await truncate(join(root, FOLDER, path), size);
  }
  disk.whole = true;
  let loads = 0;
  useRuntime(async () => ({ env, pipeline: async (...args: Parameters<typeof fakeRuntime.pipeline>) => {
    if (++loads === 1) throw new Error("std::bad_alloc");
    return fakeRuntime.pipeline(...args);
  } }));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await expect(getEmbedder().embed("x")).rejects.toThrow("bad_alloc");
  await expect(getEmbedder().embed("y")).rejects.toThrow("bad_alloc");
  expect(loads).toBe(1);
  expect(await getEmbedder().download!.status()).toMatchObject({ state: "ready", reason: "cannot_load" });
  clock.mockReturnValue(now + 10 * 60_000);
  expect(await getEmbedder().embed("z")).toEqual([1, 0]);
  expect(await getEmbedder().download!.status()).not.toHaveProperty("reason");
}, 60_000);

describe("the model before it", () => {
  it("is usable only on a server that already has its files, and is never downloaded", async () => {
    const previous = getPreviousEmbedder()!;
    expect(previous).toMatchObject({ name: "multilingual-e5-small", table: "node_embeddings", maxMeaningDistance: 0.25 });
    expect(previous.download).toBeUndefined();
    expect(await previous.ready()).toBe(false);
    await put("Xenova/multilingual-e5-small/tokenizer.json");
    await put("Xenova/multilingual-e5-small/onnx/model.onnx");
    expect(await previous.ready()).toBe(true);
    await previous.embed("cats", "query");
    expect(inputs.at(-1)![0]).toBe("query: cats"); // the e5 convention stays with e5
    expect(env.allowRemoteModels).toBe(false);
  });
});

it("files that will not load and are not what was downloaded read as not downloaded again", async () => {
  for (const [path, size] of [["config.json", 1749], ["tokenizer_config.json", 46634], ["tokenizer.json", 34363442], ["onnx/model.onnx", 199300251]] as const) {
    await put(`${FOLDER}/${path}`, 0);
    await truncate(join(root, FOLDER, path), size); // the right sizes, all zeros (a power cut)
  }
  useRuntime(async () => ({ env, pipeline: async () => { throw new Error("Protobuf parsing failed"); } }));
  expect((await getEmbedder().download!.status())!.state).toBe("ready");
  await expect(getEmbedder().embed("x")).rejects.toThrow("Protobuf");
  expect((await getEmbedder().download!.status())!.state).toBe("absent");
  expect(await getEmbedder().ready()).toBe(false);
}, 60_000);

it("is let go of only after the calls on it have finished, and loads again if asked", async () => {
  const events: string[] = [];
  let answer = () => {};
  useRuntime(async () => ({
    env,
    pipeline: async () => {
      events.push("load");
      return Object.assign(async () => { await new Promise<void>((done) => { answer = done; }); events.push("answer"); return { data: new Float32Array([1]) }; }, {
        tokenizer,
        dispose: async () => { events.push("dispose"); },
      });
    },
  }));
  const call = getPreviousEmbedder()!.embed("x");
  await expect.poll(() => events.length).toBe(1);
  const unloading = getPreviousEmbedder()!.unload!();
  answer();
  await Promise.all([call, unloading]);
  expect(events).toEqual(["load", "answer", "dispose"]);
});

it("is fetched only from the one pinned revision", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: unknown) => { asked.push(String(url)); return new Response("no", { status: 404 }); });
  await (await getEmbedder().download!.start(async () => {}))!.done;
  vi.unstubAllGlobals();
  expect(asked).toEqual(["https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m/resolve/44f0b8af0f487acd0ccf1a7cb7ae7a29a6dfc09c/config.json"]);
  expect((await getEmbedder().download!.status())!.state).toBe("failed");
});

it("without the runtime package nothing is ready and there is nothing to download", async () => {
  useRuntime(async () => { throw new Error("not installed"); });
  expect(await getEmbedder().ready()).toBe(false);
  expect(await getEmbedder().download!.status()).toBeNull();
  expect(await getEmbedder().download!.start(async () => {})).toBeNull();
});

it("the server image keeps models where compose.yaml keeps its volume", async () => {
  const compose = await readFile(join(import.meta.dirname, "../../../../compose.yaml"), "utf8");
  // The default model directory is the runtime's cache: <package>/.cache, and the image installs the package under /app.
  expect(compose).toContain("- hf_cache:/app/node_modules/@huggingface/transformers/.cache");
  expect(compose).not.toContain("ONDEN_MODEL_DIR");
});

// 3.x remembers the first model that failed to load and fails every later one the same way until a restart, so a bad
// new model would take the previous one down with it. 4.x does not (checked with 3.8.1 and 4.3.2 and a broken file).
// The runtime is not in the lockfile: one exact version, in runtime-packages.json, is what every place installs.
it("the server image, the desktop app and the instructions all install the 4.x runtime", async () => {
  const repo = join(import.meta.dirname, "../../../..");
  const read = (file: string) => readFile(join(repo, file), "utf8");
  const pinned: string = JSON.parse(await read("packages/backend/docker/runtime-packages.json")).transformersVersion;
  expect(pinned).toMatch(/^4\.\d+\.\d+$/);

  // The two builds read the version from that file, so neither writes one of its own, spelled out or spliced.
  const builds = {
    "packages/backend/docker/Dockerfile": [
      `version="$(node -p 'require("./runtime-packages.json").transformersVersion')"`,
      `npm install --no-save --workspace=packages/backend "@huggingface/transformers@$version"`,
    ],
    "packages/desktop/scripts/stage.mjs": [
      "const TRANSFORMERS_SPEC = `${TRANSFORMERS}@${RUNTIME.transformersVersion}`;",
      '"--no-audit", "--no-fund", TRANSFORMERS_SPEC]',
    ],
  };
  for (const [file, wanted] of Object.entries(builds)) {
    const text = await read(file);
    for (const line of wanted) expect(text, file).toContain(line);
    expect(text, file).not.toMatch(/(transformers|\$\{?\w+\}?|["'`])@[\d^~*]/);
  }

  for (const file of [".env.example", "packages/backend/src/services/embedder.ts"]) {
    const asked = [...(await read(file)).matchAll(/transformers@([\w.^~*$-]*\w)/g)].map((m) => m[1]);
    expect(asked.length, file).toBeGreaterThan(0);
    expect(new Set(asked), file).toEqual(new Set([pinned]));
  }
});

// The ONNX Runtime packages carry no licence file of their own, and MIT asks that it go with every copy.
it("the ONNX Runtime licence goes with the server image and the desktop app", async () => {
  const repo = join(import.meta.dirname, "../../../..");
  const licence = await readFile(join(repo, "packages/backend/notices/onnxruntime-LICENSE.txt"), "utf8");
  expect(licence).toContain("Copyright (c) Microsoft Corporation");
  expect(licence).toContain("Permission is hereby granted, free of charge");
  expect(await readFile(join(repo, "packages/backend/notices/onnxruntime-third-party.txt"), "utf8")).toContain("THIRD PARTY SOFTWARE NOTICES AND INFORMATION");
  expect(await readFile(join(repo, "packages/backend/docker/Dockerfile"), "utf8")).toContain("COPY packages/backend/notices ./packages/backend/notices");
  expect(await readFile(join(repo, "packages/desktop/scripts/stage.mjs"), "utf8")).toContain('join(root, "packages/backend/notices")');
});
