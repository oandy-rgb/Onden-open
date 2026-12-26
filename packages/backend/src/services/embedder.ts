// The models behind semantic search, each defined in one place: its name, the table its vectors live in, how far a
// match may be, and how it is run. DEFAULT is a LOCAL model (Transformers.js): no note text leaves the server.
//
//   • bekko-embedding-v1-a25m is the current one. Its files are downloaded when the owner asks
//     (services/modelFiles.ts), pinned to one revision and checked file by file.
//   • multilingual-e5-small is the one before it. It is only ever read from a disk that already has it: a server that
//     searches with it keeps doing so until every note has a vector of the current model (services/embeddings.ts).
//   • A deterministic STUB (no model, fully offline) is the default under test (NODE_ENV=test) and stays behind
//     EMBEDDING_MODE=stub. EMBEDDING_MODE = "local" | "stub" always wins.
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { config, isTest } from "../config.js";
import { discardIfDamaged, downloadModel, modelDownload, modelInstalled, removeLeftovers, type ModelDownload, type ModelPackage } from "./modelFiles.js";

const EMBED_DIM = 384;
/** How long a model that would not load, with its files whole, is left alone before it is tried again. */
const RELOAD_AFTER_MS = 10 * 60_000;

/** Which side of a search a text is: some models encode a short query and a long note differently. */
export type EmbedRole = "query" | "passage";

/** Each model that can be in use beside another has its own table (migrations 049, 321), so vectors of two
 *  models are never compared, not even inside an index. */
type VectorTable = "node_embeddings" | "node_embeddings_bekko";

export interface Embedder {
  /** Stored on each row. */
  readonly name: string;
  readonly table: VectorTable;
  /** The farthest cosine distance that still counts as a match for a person searching
   *  (0 is identical). Where related and unrelated texts fall differs per model, so it
   *  is measured with the model and changes when the model does. */
  readonly maxMeaningDistance: number;
  /** Can it embed now: its files and the runtime are on this server. */
  ready(): Promise<boolean>;
  /** Returns an L2-normalised EMBED_DIM vector. */
  embed(text: string, role?: EmbedRole): Promise<number[]>;
  /** Give back its memory, once nothing searches with it. */
  unload?(): Promise<void>;
  /** For a model the owner downloads. Both answer null when this server cannot run it at all. */
  readonly download?: {
    status(): Promise<ModelDownload | null>;
    /** `onInstalled` runs after the files are in place; `done` settles when the attempt ends, either way. */
    start(onInstalled: () => Promise<void>): Promise<{ done: Promise<void> } | null>;
    /** Clear what a stopped server left half downloaded (at server start). */
    tidy(): Promise<void>;
  };
}

// Deterministic pseudo-embedding: same text → same vector, different text →
// different vector, L2-normalised. NOT semantic — it exists so the pipeline is
// fully testable offline (an exact body match has cosine distance 0, so it
// ranks first), and so dev works before a real model is configured.
function stubVector(text: string): number[] {
  let h = 2166136261 >>> 0; // FNV-1a seed
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const v = new Array<number>(EMBED_DIM);
  let seed = h || 1;
  for (let i = 0; i < EMBED_DIM; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; // LCG
    v[i] = (seed / 4294967296) * 2 - 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

const stubEmbedder: Embedder = {
  name: "stub-v1",
  table: "node_embeddings",
  maxMeaningDistance: 0.25,
  async ready() {
    return true;
  },
  async embed(text: string) {
    return stubVector(text);
  },
};

// The runtime is an OPT-IN manual install (not a declared dependency), so the base install and CI do not pull a
// native ONNX runtime:  npm install @huggingface/transformers@4.3.2
// The server image and the desktop app install it. Without it there is no search by meaning, and nothing else changes.
const TRANSFORMERS_PKG: string = "@huggingface/transformers"; // widened → not statically resolved

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Transformers = any;
const importTransformers = (): Promise<Transformers> => import(/* @vite-ignore */ TRANSFORMERS_PKG);
let loadTransformers = importTransformers;
let runtimeMemo: Promise<Transformers | null> | null = null;

/** The runtime and the directory models are kept in, or null without the package. The directory defaults to the
 *  package's own cache, which is the volume compose.yaml keeps (`hf_cache`). */
async function runtime(): Promise<{ mod: Transformers; root: string } | null> {
  runtimeMemo ??= loadTransformers().catch(() => null);
  const mod = await runtimeMemo;
  return mod ? { mod, root: config.str("ONDEN_MODEL_DIR") || mod.env.cacheDir } : null;
}

type LocalModel = {
  name: string;
  table: VectorTable;
  maxMeaningDistance: number;
  /** Its folder under the model directory, which is also what the runtime loads it by. */
  folder: string;
  dtype?: "fp32";
  /** The most tokens one text is run with. Memory grows faster than the text (attention is quadratic), so a model
   *  that accepts far more than a small server can hold is cut here instead of at its own limit. */
  maxTokens: number;
  input(text: string, role: EmbedRole): string;
};

/** The text cut to its first `maxTokens` tokens, through the model's own tokenizer. Decoding and re-encoding can move
 *  a token or two at the cut; the runtime still truncates at the model's own limit after this. */
function cutToTokens(tokenizer: { encode(text: string): number[]; decode(ids: number[], options: { skip_special_tokens: boolean }): string }, text: string, maxTokens: number): string {
  const ids = tokenizer.encode(text);
  return ids.length <= maxTokens ? text : tokenizer.decode(ids.slice(0, maxTokens), { skip_special_tokens: true });
}

function localEmbedder(model: LocalModel, present: (root: string) => Promise<boolean>, download?: ModelPackage): Embedder {
  let extractor: Promise<Transformers> | null = null;
  /** The last load that failed though the files are whole (memory, say): trying again at once would fail the same way. */
  let unloadable: { err: unknown; until: number } | null = null;
  const cannotLoad = () => unloadable !== null && Date.now() < unloadable.until;
  const load = async (): Promise<Transformers> => {
    const rt = await runtime();
    if (!rt) throw new Error("Search by meaning needs the @huggingface/transformers package (npm install @huggingface/transformers@4.3.2).");
    // Model files reach this server only through modelFiles.ts, checked: the runtime never fetches one itself.
    rt.mod.env.allowRemoteModels = false;
    rt.mod.env.localModelPath = rt.root;
    try {
      return await rt.mod.pipeline("feature-extraction", model.folder, { local_files_only: true, ...(model.dtype ? { dtype: model.dtype } : {}) });
    } catch (err) {
      // Files gone bad on the disk would fail every time, with no way back: they read as not downloaded instead.
      const discarded = download ? await discardIfDamaged(rt.root, download) : false;
      if (!discarded) unloadable = { err, until: Date.now() + RELOAD_AFTER_MS };
      throw err;
    }
  };
  /** Calls under way: the model is not let go of under them. */
  const running = new Set<Promise<unknown>>();
  const run = async (text: string, role: EmbedRole): Promise<number[]> => {
    if (!extractor) {
      if (cannotLoad()) throw unloadable!.err;
      extractor = load();
      // The rejected promise is not kept; whether the next call loads again is `unloadable`'s to say.
      extractor.catch(() => { extractor = null; });
    }
    const ex = await extractor;
    const out = await ex(cutToTokens(ex.tokenizer, model.input(text, role), model.maxTokens), { pooling: "mean", normalize: true });
    return Array.from(out.data as Float32Array);
  };
  return {
    name: model.name,
    table: model.table,
    maxMeaningDistance: model.maxMeaningDistance,
    async ready() {
      const rt = await runtime();
      return rt !== null && (await present(rt.root));
    },
    async embed(text, role = "passage") {
      const call = run(text, role);
      running.add(call);
      try {
        return await call;
      } finally {
        running.delete(call);
      }
    },
    async unload() {
      unloadable = null;
      const held = extractor;
      if (!held) return;
      extractor = null;
      await Promise.allSettled(running);
      await (await held.catch(() => null))?.dispose?.();
    },
    ...(download ? {
      download: {
        async status() {
          const rt = await runtime();
          if (!rt) return null;
          const found = await modelDownload(rt.root, download);
          return found.state === "ready" && cannotLoad() ? { ...found, reason: "cannot_load" } : found;
        },
        async start(onInstalled) {
          const rt = await runtime();
          if (!rt) return null;
          unloadable = null;
          return { done: downloadModel(rt.root, download, onInstalled) };
        },
        async tidy() {
          const rt = await runtime();
          if (rt) await removeLeftovers(rt.root, download);
        },
      },
    } : {}),
  };
}

const BEKKO_REVISION = "44f0b8af0f487acd0ccf1a7cb7ae7a29a6dfc09c";

/** MIT (its model card). 234 MB. */
const BEKKO_FILES: ModelPackage = {
  folder: "bekko-embedding-v1-a25m-44f0b8af",
  baseUrl: `https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m/resolve/${BEKKO_REVISION}`,
  files: [
    { path: "config.json", bytes: 1749, sha256: "1719a7afae7032fd3b1320af2673740a17ac5fa7e6a12bb5b09e2611bfe8305a" },
    { path: "tokenizer_config.json", bytes: 46634, sha256: "2ee40d1066ac855e1ea38ac422dbe1f3ddf84c9d415e79272adce569668f3de4" },
    { path: "tokenizer.json", bytes: 34363442, sha256: "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392" },
    { path: "onnx/model.onnx", bytes: 199300251, sha256: "d676a3d4f769e63de4bf6778068761eced1721f29b1b6909e94b3f9544e2edd3" },
  ],
};

const bekko = localEmbedder(
  {
    name: "bekko-embedding-v1-a25m",
    table: "node_embeddings_bekko",
    // Measured with this model on 30 mixed Chinese and English notes: the distance that best separates the note a
    // query is about from unrelated ones is 0.649 (93% right either way; the nearest unrelated was 0.658).
    maxMeaningDistance: 0.65,
    folder: BEKKO_FILES.folder,
    dtype: "fp32", // onnx/model.onnx
    // The model takes up to 8192, at which one long note peaks at about 5.1 GB: more than a 4 GB server has. At 2048 the
    // peak is about 1.1 GB, of which loading the model is about 730 MB. A long note is found by meaning from its beginning
    // only; the words after that are found by the text search (services/textSearch.ts), PDF text included. Cut rather
    // than split into pieces: a note has one vector, and embedding every piece takes time in proportion to the note.
    maxTokens: 2048,
    input: (text) => text, // its model card: no prefix on either side
  },
  (root) => modelInstalled(root, BEKKO_FILES),
  BEKKO_FILES,
);

const E5_FOLDER = "Xenova/multilingual-e5-small";

const e5 = localEmbedder(
  {
    name: "multilingual-e5-small",
    table: "node_embeddings",
    maxMeaningDistance: 0.25, // never measured for this model: kept as it was
    folder: E5_FOLDER,
    maxTokens: 512, // its own limit
    input: (text, role) => `${role}: ${text}`, // the e5 convention
  },
  async (root) => (await Promise.all(["tokenizer.json", "onnx/model.onnx"].map((f) => stat(join(root, E5_FOLDER, f)).then(() => true, () => false)))).every(Boolean),
);

type Models = { current: Embedder; previous: Embedder | null };
let cached: Models | null = null;

function models(): Models {
  if (cached) return cached;
  const mode = config.str("EMBEDDING_MODE") ?? (isTest() ? "stub" : "local");
  cached = mode === "stub" ? { current: stubEmbedder, previous: null } : { current: bekko, previous: e5 };
  return cached;
}

/** The model notes are embedded with from now on. */
export const getEmbedder = (): Embedder => models().current;

/** The one before it, for a server still searching with it. */
export const getPreviousEmbedder = (): Embedder | null => models().previous;

// Test seam: override the models (no argument returns to EMBEDDING_MODE) and the runtime package.
export function __setEmbedderForTest(current: Embedder | null, previous: Embedder | null = null, runtimeLoader: (() => Promise<Transformers>) | null = null): void {
  cached = current ? { current, previous } : null;
  loadTransformers = runtimeLoader ?? importTransformers;
  runtimeMemo = null;
}

/** pgvector text format for a parameter: `[a,b,c]` (JSON happens to match). */
export function toVectorLiteral(vec: number[]): string {
  return JSON.stringify(vec);
}
