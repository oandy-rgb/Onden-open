// What notes hold that an AI's direct write may not bring about (spine/aiWrite.ts): what they make a browser fetch from
// outside Onden (the text each shows, its properties, and the properties that text will give once its save is derived —
// after the commit, so not yet stored when the write is judged) and their `{{skill}}` and `{{memory}}` blocks, which decide
// what an AI is told. Read by their owners, judged by @onden/markdown.

import { functionBlocks } from "@onden/markdown/function-blocks";
import { AI_READ_FUNCTIONS } from "@onden/markdown/block-functions";
import { outsideContentOf, outsidePictureOf } from "@onden/markdown/outside-content";
import { db } from "../dbKysely.js";
import { registerOutsideContentReader } from "../spine/aiWrite.js";
import { attributeValuesOf } from "./attributeChange.js";
import { jsonObject } from "./functionRefs.js";
import { bodyAttributes } from "./nodes.js";
import { shownTextOf } from "./shownBody.js";

/** The properties a gallery view of this workspace was told to draw as the cover. */
async function chosenCoverFields(workspaceId: string): Promise<Set<string>> {
  const views = await db.selectFrom("function_refs").select("config").where("workspace_id", "=", workspaceId).where("instance", "<>", "").execute();
  return new Set(views.map((view) => jsonObject(jsonObject(view.config).layout_config).cover_field).filter((field): field is string => typeof field === "string"));
}

async function outsideContentOfNotes(workspaceId: string, noteIds: readonly string[]): Promise<{ fetched: string[]; marked: string[] }> {
  const found: string[] = [];
  const marked: string[] = [];
  const properties = await attributeValuesOf(workspaceId, noteIds);
  for (const id of noteIds) {
    const text = (await shownTextOf(workspaceId, id)) ?? "";
    for (const address of outsideContentOf(text)) found.push(`${id} ${address}`);
    for (const fn of AI_READ_FUNCTIONS) for (const block of functionBlocks(text, fn)) marked.push(`${id} ${fn} ${text.slice(block.start, block.end).trim()}`);
    for (const [key, { value }] of bodyAttributes(text)) properties.push({ node_id: id, key, value });
  }
  const chosen = properties.length ? await chosenCoverFields(workspaceId) : new Set<string>();
  for (const { node_id, key, value } of properties) {
    const address = outsidePictureOf(key, value, chosen);
    if (address) found.push(`${node_id} ${address}`);
  }
  return { fetched: found, marked };
}

registerOutsideContentReader(outsideContentOfNotes);
