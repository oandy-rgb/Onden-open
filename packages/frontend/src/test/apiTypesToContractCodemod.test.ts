// The codemod that moved the wire types' imports from lib/api to @onden/contract (scripts/codemods/apiTypesToContract.mjs).
// It is re-run on a newer main, so its splitting, merging and idempotence are pinned here.
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { rewriteSource } from "../../../../scripts/codemods/apiTypesToContract.mjs";

const file = join(__dirname, "../components/Example.tsx");

describe("apiTypesToContract codemod", () => {
  it("splits a mixed import, keeping the non-type half on lib/api", () => {
    const before = `import { api, nodeNeedsBody, type ContentNode, type Canvas } from "../lib/api";\nconst x = 1;\n`;
    expect(rewriteSource(before, file)).toBe(
      `import { api, nodeNeedsBody, type Canvas } from "../lib/api";\nimport type { ContentNode } from "@onden/contract";\nconst x = 1;\n`,
    );
  });

  it("repoints an import that only took moved types, and keeps aliases", () => {
    const before = `import type { Bootstrap, Workspace as W } from '../lib/api';\n`;
    expect(rewriteSource(before, file)).toBe(`import type { Bootstrap, Workspace as W } from '@onden/contract';\n`);
  });

  it("merges into an existing @onden/contract import instead of adding a second one", () => {
    const before = `import type { Page } from "@onden/contract";\nimport type { NodeEdge } from "../lib/api";\n`;
    expect(rewriteSource(before, file)).toBe(`import type { Page, NodeEdge } from "@onden/contract";\n`);
    const valueImport = `import { schema } from "@onden/contract";\nimport { ApiError, type NodeTask } from "../lib/api";\n`;
    expect(rewriteSource(valueImport, file)).toBe(`import { schema, type NodeTask } from "@onden/contract";\nimport { ApiError } from "../lib/api";\n`);
  });

  it("rewrites re-exports and import() type queries", () => {
    expect(rewriteSource(`export type { FieldDef } from "../lib/api";\n`, file)).toBe(`export type { FieldDef } from "@onden/contract";\n`);
    expect(rewriteSource(`let n: import("../lib/api").ContentNode;\n`, file)).toBe(`let n: import("@onden/contract").ContentNode;\n`);
  });

  it("leaves other modules and other names alone, and a second run changes nothing", () => {
    const untouched = `import { type ContentNode } from "./api";\nimport { api } from "../lib/api";\n`;
    expect(rewriteSource(untouched, file)).toBe(untouched);
    const once = rewriteSource(`import {\n  api, type Bootstrap,\n} from "../lib/api";\n`, file);
    expect(rewriteSource(once, file)).toBe(once);
  });
});
