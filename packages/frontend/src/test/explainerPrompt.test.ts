// @vitest-environment node
// What the built-in AI is told about ```explainer (backend services/harness/answerForms.ts) against what the
// interpreter really offers: the same words and colours, and an example that runs.
import { describe, expect, it } from "vitest";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { ANSWER_FORMS, answerForms } from "../../../backend/src/services/harness/answerForms";
import { COLORS } from "../lib/explainer/frame";
import { interpret } from "../lib/explainer/interpret";

const told = answerForms(true).slice(ANSWER_FORMS.length);
const [prose = "", example = ""] = told.split("\n```explainer\n");
const run = async (source: string) => {
  const result = interpret(await newQuickJSWASMModuleFromVariant(variant), source, {});
  if (!result.ok) throw new Error(`did not run: ${result.reason} ${result.line ?? ""}`);
  return result.frame;
};

describe("what the AI is told about explainer blocks", () => {
  it("names exactly the words the prelude gives a program", async () => {
    // The prelude's words are the only enumerable globals.
    const [said] = (await run("say(Object.keys(globalThis).join())")).items;
    const words = said?.kind === "say" ? said.text.split(",") : [];
    const named = [...prose.matchAll(/\b([a-z]+)\(/g)].map((m) => m[1]);
    expect(named.sort()).toEqual(words.sort());
  });

  it("names exactly the colours a style takes", () => {
    const listed = /take (ink.*?none)\./.exec(prose)?.[1]?.split(/, | or /);
    expect(listed).toEqual([...COLORS]);
  });

  it("gives an example that runs and draws", async () => {
    const frame = await run(example.replace(/\n```$/, ""));
    expect(frame.controls.map((c) => c.kind)).toEqual(["slider"]);
    expect(frame.items.map((i) => i.kind)).toEqual(["canvas", "say"]);
  });

  it("is right that two controls with one name are an error", async () => {
    await expect(run('button("a"); button("a")')).rejects.toThrow("did not run: error");
  });
});
