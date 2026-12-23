// The model's tools ARE the MCP registry's tools: each one is described to the service
// as JSON Schema, and a call runs the same callTool() that MCP calls — same grant
// check, same rate budget, same audit event, same handler. No second tool
// implementation exists here.
import { z } from "zod";
import type { ActorCtx } from "../../../types.js";
import { callTool, listTools, mcpSafeError, toolsOfferedIn, type AgentTool } from "../../agentTools/index.js";
import { MAX_IMAGES_PER_SESSION, MAX_IMAGE_BYTES_PER_SESSION } from "./limits.js";
import type { ToolCall, ToolImage, ToolResult, ToolSpec, Turn } from "./protocols/index.js";

/** The tools an api session is offered: reading tools and writing tools. A writing
 *  tool cannot write: the session's write mode is 'suggest', so updateNode files a
 *  suggestion and the spine refuses every other domain event (toolScope.ts
 *  assertWriteModeAllows). `publish` tools are never offered. This list only saves
 *  the model wasted turns; the safety does not rest on it. */
export function toolsForRuntime(): AgentTool[] {
  return listTools().filter((tool) => tool.access === "read" || (tool.access === "write" && !NOT_FOR_API.has(tool.name)));
}

/** Write tools whose effect is not a mutate() event, so the spine's suggest-only rule
 *  cannot cover them. proposeTagPack files an owner-approval request through the outbox. */
const NOT_FOR_API: ReadonlySet<string> = new Set(["proposeTagPack"]);

/** What a session may still send the model as pictures. One per session (run.ts); `refused` is set once the service said
 *  this model does not take pictures, after which none is sent. */
type ImageAllowance = { images: number; bytes: number; refused: boolean };
export const imageAllowance = (): ImageAllowance => ({ images: MAX_IMAGES_PER_SESSION, bytes: MAX_IMAGE_BYTES_PER_SESSION, refused: false });

/** Told to the model in place of a picture this model cannot take, so it can tell the person. */
const IMAGES_REFUSED_TEXT =
  "(This AI model does not accept pictures, so the picture was not sent. Tell the person that the model chosen for Onden's AI cannot look at pictures; choosing a model that accepts images in Settings would let it see the page.)";
const imagesSpentText = (max: number) =>
  `(The picture was not sent: this conversation has already been sent ${max} pictures or as many bytes as one conversation may. Answer from what you have, or ask the person to start a new question.)`;

/** A tool's result as the model gets it: the text parts, and the pictures the allowance still lets through. */
function resultOf(tool: AgentTool, result: unknown, allowance: ImageAllowance): { text: string; images: ToolImage[] } {
  if (!tool.mcpContent) return { text: JSON.stringify(result, null, 2) ?? "null", images: [] };
  const blocks = tool.mcpContent(result);
  const texts = blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
  const images: ToolImage[] = [];
  for (const block of blocks) {
    if (block.type !== "image") continue;
    const bytes = Math.ceil((block.data.length * 3) / 4);
    if (allowance.refused) { texts.push(IMAGES_REFUSED_TEXT); continue; }
    if (allowance.images < 1 || allowance.bytes < bytes) { texts.push(imagesSpentText(MAX_IMAGES_PER_SESSION)); continue; }
    allowance.images -= 1;
    allowance.bytes -= bytes;
    images.push({ mime: block.mimeType, dataBase64: block.data });
  }
  return { text: texts.join("\n") || "(no text result)", images };
}

/** The turns with every picture taken out and the refusal said in its place: what is sent again after the service refused
 *  a request that carried pictures (run.ts). */
export function turnsWithoutImages(turns: Turn[]): Turn[] {
  return turns.map((turn) => (turn.role !== "tool" ? turn : {
    role: "tool",
    results: turn.results.map(({ images, ...r }): ToolResult => (images?.length ? { ...r, text: `${r.text}\n${IMAGES_REFUSED_TEXT}` } : r)),
  }));
}

export const turnsHaveImages = (turns: Turn[]): boolean => turns.some((t) => t.role === "tool" && t.results.some((r) => (r.images?.length ?? 0) > 0));

/** The registry's tools this workspace offers (a switched-off module's tools are left out), as the neutral
 *  tool description every format adapter converts. */
export async function toolSpecs(workspaceId: string): Promise<ToolSpec[]> {
  return (await toolsOfferedIn(workspaceId, toolsForRuntime())).map((tool) => {
    const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.inputSchema as z.ZodType) as Record<string, unknown>;
    return { name: tool.name, description: tool.description, inputSchema };
  });
}

/** Run one call the model asked for as this session's actor. A failure is the result the model sees, never a crash.
 *  Pictures in the result count against `allowance` (the session's). */
export async function runToolCall(call: ToolCall, actor: ActorCtx, workspaceId: string, allowance: ImageAllowance = imageAllowance()): Promise<ToolResult> {
  const tool = toolsForRuntime().find((t) => t.name === call.name);
  if (!tool) return { callId: call.id, text: `unknown tool: ${call.name}`, isError: true };
  if (call.badArguments) return { callId: call.id, text: "the arguments were not valid JSON", isError: true };
  try {
    const { text, images } = resultOf(tool, await callTool(tool.name, call.input, { actor, workspaceId }), allowance);
    return { callId: call.id, text, isError: false, ...(images.length > 0 ? { images } : {}) };
  } catch (error) {
    return { callId: call.id, text: mcpSafeError(error).message, isError: true };
  }
}
