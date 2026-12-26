// Guard: where cryptography comes from (docs/security/asvs-l2.json V11.2.1, V11.4.1, V11.5.1). Across the product code
// of every package (and the frontend's service workers):
//   1. cryptography is node:crypto, the platform's WebCrypto, or the @noble libraries: no other package whose name says
//      it does cryptography is imported or declared, and no algorithm is written by hand (found by its start constants);
//   2. SHA-1 and MD5 appear only in the files listed with what they are for, none of it security;
//   3. Math.random appears only in the files listed with what it is for: nothing that must be unguessable.
// Read from the source, not run: a library this cannot tell by name, a hand-written cipher without these constants, or a
// name put together at run time passes.
// Not read: the Android app's Java, the database migrations (old ones call md5/sha1; db/schema.sql, the functions as
// they are now, is read), vendored files (VENDORED), scripts/, docker/ and tests.
// The strength of the secrets themselves is tested by behaviour (packages/backend/src/test/secretStrength.test.ts).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { matches, sourceFiles, staleAllowances, violations, type OwnerRule, type SourceFile } from "./sources";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const PACKAGES = readdirSync(join(ROOT, "packages"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
/** Other people's built files kept in the repo (their licences and versions are scripts/thirdPartyNotices.mjs's). */
const VENDORED = ["packages/frontend/public/pdf.worker.min.mjs"];

/** Every package's src, the stand-ins the browser build swaps in for Node, the service workers, and the database's functions. */
function productFiles(): SourceFile[] {
  const walk = { extensions: ["ts", "tsx", "mts", "js", "mjs", "cjs", "astro"] };
  const dirs = [
    ...PACKAGES.map((name) => join(ROOT, "packages", name, "src")),
    ...["backend/browser-shims", "frontend/public", "frontend/browser-sw"].map((dir) => join(ROOT, "packages", dir)),
  ];
  const paths = [...dirs.filter((d) => existsSync(d)).flatMap((d) => sourceFiles(d, walk)), join(ROOT, "packages/backend/db/schema.sql")];
  return paths.map((path) => ({ path: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") }))
    .filter((f) => !VENDORED.includes(f.path));
}

/** The file without its comments: parsed, so a `* b()` continuation line or a call after a block comment on the same
 *  line is still code. SQL loses its `--` lines; an .astro file is read as it is. */
function uncommented({ path, text }: SourceFile): string {
  if (path.endsWith(".sql")) return text.split("\n").filter((line) => !/^\s*--/.test(line)).join("\n");
  if (path.endsWith(".astro")) return text;
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.m?ts$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  return ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind));
}

const CRYPTO_NAME = /crypt|cipher|sha-?\d|md5|hmac|noble|sodium|nacl|forge|jose|jsonwebtoken|jwt|argon|pbkdf|hash\b|hashes|openpgp|elliptic|blake|keccak|ripemd|chacha|salsa|secp\d|(?<![a-z])(aes|rsa|ecdsa|ecdh|pgp)(?![a-z])/i;
/** pglite's pgcrypto is PostgreSQL's own extension, built for the database that runs in-process. */
const APPROVED = /^(node:crypto|crypto|@noble\/(hashes|curves|ciphers)(\/.*)?|@electric-sql\/pglite\/contrib\/pgcrypto)$/;
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'`]([^"'`./][^"'`]*)["'`]/gm;

const cryptoImports = (text: string) => [...text.matchAll(IMPORT)].map((m) => m[1]!).filter((name) => CRYPTO_NAME.test(name) && !APPROVED.test(name));
/** Parsed only when the raw text already shows one (comments can add a match, never hide one). */
const foreignImports = (files: SourceFile[]) => files.filter((f) => cryptoImports(f.text).length > 0)
  .flatMap((f) => cryptoImports(uncommented(f)).map((name) => `${f.path}: ${name}`));
const foreignDependencies = (manifests: Array<{ path: string; json: Record<string, unknown> }>) => manifests.flatMap(({ path, json }) =>
  ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((key) => Object.keys((json[key] ?? {}) as object))
    .filter((name) => CRYPTO_NAME.test(name) && !APPROVED.test(name)).map((name) => `${path}: ${name}`));

/** A rule whose only allowed files are its listed ones, judged on the code without comments. `hint` is what any match
 *  has in its raw text, so most files are never parsed. */
const listed = (what: string, hint: RegExp, found: RegExp, exceptions: Record<string, string>): OwnerRule =>
  ({ what, pattern: hint, detect: (file) => found.test(uncommented(file)), owners: [], exceptions });

// ratchet:list HAND_WRITTEN
const HAND_WRITTEN: Record<string, string> = {
  "packages/frontend/src/lib/uuid.ts": "SHA-1 for name-based ids only: a plain-HTTP page on a home network has no crypto.subtle",
  "packages/markdown/src/textPatch.ts": "SHA-256 of a note's text, for the same pages; textPatch.test.ts compares it with node:crypto's",
};

// ratchet:list WEAK_HASH_USES
const WEAK_HASH_USES: Record<string, string> = {
  "packages/backend/src/utils.ts": "gitBlobSha (git's own blob id) and uuidV5 (name-based ids)",
  "packages/frontend/src/lib/uuid.ts": "name-based ids, the same as the server's",
  "packages/backend/src/spine/stamps.ts": "md5 in one query, to count how many different stamps a row has",
  "packages/backend/browser-shims/crypto.mjs": "the browser build's createHash, for the two uses above",
  "packages/backend/db/schema.sql": "name-based ids in SQL, and md5 as a short index key over a row's version list",
};

// ratchet:list MATH_RANDOM_USES
const MATH_RANDOM_USES: Record<string, string> = {
  "packages/backend/browser-shims/vfs.mjs": "a temporary folder name in the browser's in-memory file system",
  "packages/backend/src/modules/collab/room.ts": "a seat's handle in a room; every request with it is checked against the signed-in person",
  "packages/backend/src/services/heldActor.ts": "spreads re-checks over time",
  "packages/desktop/src/dataOwner.mjs": "jitter between retries",
  "packages/frontend/public/sw.js": "the key a shared form waits under in this browser's own cache",
  "packages/frontend/src/hooks/useCanvasActions.ts": "ids of imported canvas cards",
  "packages/frontend/src/lib/appStore.ts": "ids of on-screen notices",
  "packages/frontend/src/lib/explainer/prelude.ts": "replaces Math.random inside an explainer with a seeded one",
};

const BY_HAND_CONSTANTS = /0x67452301|0x6a09e667|0x5be0cd19|0x61707865|0x63,\s*0x7c,\s*0x77,\s*0x7b/i;
const WEAK_HASH_NAMED = /["'`][\w-]*(sha-?1|md5)(?!\d)[\w-]*["'`]|@noble\/hashes\/legacy|\b(sha1|md5)\s*\(/i;
/** Math.random, Math["random"] and `const { random } = Math`. */
const MATH_RANDOM_NAMED = /\bMath\s*(\??\.\s*random\b|\[\s*["'`]random["'`]\s*\])|\{[^{}]*\brandom\b[^{}]*\}\s*=\s*Math\b/;

const BY_HAND = listed("writes a digest or cipher by hand", BY_HAND_CONSTANTS, BY_HAND_CONSTANTS, HAND_WRITTEN);
const WEAK_HASH = listed("names SHA-1 or MD5", /sha-?1|md5|hashes\/legacy/i, WEAK_HASH_NAMED, WEAK_HASH_USES);
const MATH_RANDOM = listed("uses Math.random", /\bMath\b/, MATH_RANDOM_NAMED, MATH_RANDOM_USES);

const FILES = productFiles();
const check = (rule: OwnerRule) => {
  expect(violations(FILES, rule), rule.what).toEqual([]);
  expect(staleAllowances(FILES, rule), `${rule.what}: listed, but no longer does`).toEqual([]);
};

describe("cryptography comes from the approved places", () => {
  it("the walk reaches the files the rules are about", () => {
    for (const path of ["packages/backend/src/utils.ts", "packages/pairing/src/pairing.ts", "packages/relay/src/crypto.ts", "packages/desktop/src/dataLayout.mjs", "packages/frontend/public/sw.js", "packages/frontend/browser-sw/media-sw.js"]) {
      expect(FILES.map((f) => f.path)).toContain(path);
    }
  });

  it("no other cryptography package is imported or declared", () => {
    expect(foreignImports(FILES)).toEqual([]);
    const manifests = ["package.json", ...PACKAGES.map((name) => `packages/${name}/package.json`)].filter((path) => existsSync(join(ROOT, path)));
    expect(foreignDependencies(manifests.map((path) => ({ path, json: JSON.parse(readFileSync(join(ROOT, path), "utf8")) })))).toEqual([]);
  });

  it("no algorithm is written by hand, except the listed ones", () => { check(BY_HAND); });

  it("SHA-1 and MD5 are named only in the listed files, each for something that is not security", () => { check(WEAK_HASH); });

  it("Math.random is used only in the listed files, each for something that need not be unguessable", () => { check(MATH_RANDOM); });
});

describe("the crypto guard fails where it should (negative controls)", () => {
  const file = (text: string): SourceFile => ({ path: "x.ts", text });
  it("another library, imported or declared, is named; the approved ones and relative paths are not", () => {
    expect(foreignImports([file('import bcrypt from "bcrypt";\nconst m = await import(`crypto-js`);\nimport "openpgp";')])).toEqual(["x.ts: bcrypt", "x.ts: crypto-js", "x.ts: openpgp"]);
    expect(foreignImports([file('import { a } from "node:crypto";\nimport { b } from "@noble/hashes/sha2.js";\nimport c from "./sha1";\nimport d from "rss-parser";')])).toEqual([]);
    const dependencies = { jsonwebtoken: "1", elliptic: "1", "aes-js": "1", blakejs: "1", "@noble/curves": "1", "rss-parser": "1", zod: "1" };
    expect(foreignDependencies([{ path: "p.json", json: { dependencies } }])).toEqual(["p.json: jsonwebtoken", "p.json: elliptic", "p.json: aes-js", "p.json: blakejs"]);
  });
  it("a hand-written digest, a weak hash and Math.random are found however they are spelled; a comment that names them is not", () => {
    expect(matches(BY_HAND, file("let h = 0x67452301;"))).toBe(true);
    for (const text of ['createHash("md5")', "createHash(`sha1`)", 'createSign("RSA-SHA1")', 'subtle.digest("SHA-1", b)', "const x = a\n  * md5(b);", '/* short */ createHash("sha1");']) {
      expect(matches(WEAK_HASH, file(text)), text).toBe(true);
    }
    for (const text of ["const t = Math.random();", 'Math["random"]()', "const { random } = Math;", "const x = 2\n  * Math.random();", "/* id */ Math.random();"]) {
      expect(matches(MATH_RANDOM, file(text)), text).toBe(true);
    }
    expect(matches(WEAK_HASH, file('// sha1( is not used\n/* "md5" */\ncreateHash("sha256"); subtle.digest("SHA-128", b)'))).toBe(false);
    expect(matches(MATH_RANDOM, file("/**\n * Math.random is not used\n */\nconst r = 1; // Math.random"))).toBe(false);
  });
});
